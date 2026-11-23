import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cachePathFor } from '../src/cache.js';
import { bundledBody, locateBundle, NOTE_CACHE_POISONED, reanimate, ReanimationError } from '../src/reanimate.js';
import type { ReanimateTarget } from '../src/reanimate.js';
import { createRegistryClient, RegistryHttpError } from '../src/registry.js';
import { parseSri, sriOf } from '../src/sri.js';
import type { LedgerEntry, RegistryClient, ReanimationReason, VersionManifest } from '../src/types.js';
import { buildTgz, fingerprintsOf, makeTempDir, removeDir, sha512Hex } from './helpers/tarballs.js';
import type { FileTree } from './helpers/tarballs.js';

const live = process.env.DEPGUARD_OFFLINE_TESTS === '1' ? describe.skip : describe;

const REG = 'https://reg.example';
const tree: FileTree = {
  'package.json': '{"name":"demo","version":"1.0.0","scripts":{"postinstall":"node setup.js"}}',
  'index.js': 'module.exports = "true body";\n',
  'lib/util.js': 'exports.x = 1;\n',
  '.gitignore': 'node_modules\n',
};

interface FakeRegistry extends RegistryClient {
  calls: string[];
}

/** A RegistryClient double that serves fixed answers and records every call. */
function fakeRegistry(options: {
  manifest?: VersionManifest | undefined | Error;
  tarball?: Buffer | Error;
}): FakeRegistry {
  const calls: string[] = [];
  return {
    registryUrl: REG,
    calls,
    async versionManifest(name, version) {
      calls.push(`manifest ${name}@${version}`);
      if (options.manifest instanceof Error) throw options.manifest;
      return options.manifest;
    },
    async keys() {
      calls.push('keys');
      return [];
    },
    async attestations(url) {
      calls.push(`attestations ${url}`);
      return undefined;
    },
    async tarball(url) {
      calls.push(`tarball ${url}`);
      if (options.tarball instanceof Error) throw options.tarball;
      if (!options.tarball) throw new Error('no tarball scripted');
      return options.tarball;
    },
  };
}

async function expectFailure(promise: Promise<unknown>, reason: ReanimationReason): Promise<ReanimationError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ReanimationError);
  expect((error as ReanimationError).reason).toBe(reason);
  expect((error as ReanimationError).message.length).toBeGreaterThan(10);
  return error as ReanimationError;
}

let cacheDir: string;
let tgz: Buffer;
let integrity: string;
const target = (extra: Partial<ReanimateTarget> = {}): ReanimateTarget => ({
  name: 'demo',
  version: '1.0.0',
  integrity,
  resolved: 'https://registry.npmjs.org/demo/-/demo-1.0.0.tgz',
  ...extra,
});

async function putInCache(sri: string, data: Buffer): Promise<void> {
  const hash = parseSri(sri)[0];
  if (!hash) throw new Error('bad sri');
  const file = cachePathFor(cacheDir, hash);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, data);
}

beforeEach(async () => {
  cacheDir = await makeTempDir();
  tgz = await buildTgz(tree);
  integrity = sriOf(tgz);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await removeDir(cacheDir);
});

describe('reanimate: the true body', () => {
  it('reanimates from a verified npm cache entry without touching the network', async () => {
    await putInCache(integrity, tgz);
    const registry = fakeRegistry({});
    const body = await reanimate(target(), { cacheDir, registry });
    expect(body.source).toBe('cache');
    expect(body.integrity).toBe(integrity);
    expect(registry.calls).toEqual([]);
  });

  it('downloads, verifies and indexes the tarball as npm installs it', async () => {
    const registry = fakeRegistry({ tarball: tgz });
    const body = await reanimate(target(), { cacheDir, registry });
    expect(body.source).toBe('registry');
    expect(body.name).toBe('demo');
    expect(body.version).toBe('1.0.0');
    // npm installs a published .gitignore as .npmignore.
    const { '.gitignore': gitignore, ...rest } = tree;
    expect(body.files).toEqual(fingerprintsOf({ ...rest, '.npmignore': gitignore ?? '' }));
    expect(body.manifest).toMatchObject({ name: 'demo', scripts: { postinstall: 'node setup.js' } });
    expect(body.read('index.js')?.toString()).toBe(tree['index.js']);
    expect(body.read('.npmignore')?.toString()).toBe('node_modules\n');
    expect(body.read('.gitignore')).toBeUndefined();
    expect(body.read('missing.js')).toBeUndefined();
    expect(body.notes).toEqual([]);
    // registry.npmjs.org URLs go through the configured registry, as npm does by default.
    expect(registry.calls).toEqual([`tarball ${REG}/demo/-/demo-1.0.0.tgz`]);
  });

  it('downloads from a non-registry https tarball URL as recorded', async () => {
    const registry = fakeRegistry({ tarball: tgz });
    await reanimate(target({ resolved: 'https://cdn.example/demo.tgz' }), { cacheDir, registry });
    expect(registry.calls).toEqual(['tarball https://cdn.example/demo.tgz']);
  });

  it('uses the canonical registry URL when the ledger records no resolved', async () => {
    const registry = fakeRegistry({ tarball: tgz });
    await reanimate(target({ resolved: undefined, name: '@s/demo' }), { cacheDir, registry });
    expect(registry.calls).toEqual([`tarball ${REG}/@s/demo/-/demo-1.0.0.tgz`]);
  });

  it('uses the registry integrity for that exact version when the ledger has none', async () => {
    const manifest: VersionManifest = { name: 'demo', version: '1.0.0', dist: { integrity, tarball: `${REG}/canonical.tgz` } };
    const registry = fakeRegistry({ manifest, tarball: tgz });
    const body = await reanimate(target({ integrity: undefined, resolved: 'https://elsewhere.example/other.tgz' }), { cacheDir, registry });
    expect(body.integrity).toBe(integrity);
    expect(registry.calls).toEqual(['manifest demo@1.0.0', `tarball ${REG}/canonical.tgz`]);
    expect(body.notes.join('\n')).toMatch(/registry integrity/);
  });

  it('falls back to dist.shasum (sha1) when the registry has no dist.integrity', async () => {
    const shasum = sriOf(tgz, 'sha1');
    const hex = Buffer.from(shasum.slice('sha1-'.length), 'base64').toString('hex');
    const registry = fakeRegistry({ manifest: { name: 'demo', version: '1.0.0', dist: { shasum: hex } }, tarball: tgz });
    const body = await reanimate(target({ integrity: undefined }), { cacheDir, registry });
    expect(body.integrity).toBe(shasum);
  });

  it('treats an unusable ledger integrity as absent and says so', async () => {
    const registry = fakeRegistry({ manifest: { name: 'demo', version: '1.0.0', dist: { integrity } }, tarball: tgz });
    const body = await reanimate(target({ integrity: 'md5-abcdef' }), { cacheDir, registry });
    expect(body.integrity).toBe(integrity);
    expect(body.notes[0]).toMatch(/md5-abcdef/);
  });

  it('notes a poisoned cache entry, then re-downloads and verifies', async () => {
    await putInCache(integrity, Buffer.from('poisoned bytes'));
    const registry = fakeRegistry({ tarball: tgz });
    const body = await reanimate(target(), { cacheDir, registry });
    expect(body.source).toBe('registry');
    expect(body.notes.some((n) => n.startsWith(NOTE_CACHE_POISONED))).toBe(true);
  });

  it('notes links and unsafe entries that npm would not extract', async () => {
    const { rawTar } = await import('./helpers/tarballs.js');
    const odd = gzipSync(
      rawTar([
        { name: 'package/package.json', body: '{"name":"odd"}' },
        { name: 'package/link', type: '2', linkname: '/etc/passwd' },
        { name: 'package/../escape.js', body: 'x' },
      ]),
    );
    const registry = fakeRegistry({ tarball: odd });
    const body = await reanimate(target({ integrity: sriOf(odd) }), { cacheDir, registry });
    expect([...body.files.keys()]).toEqual(['package.json']);
    expect(body.notes).toHaveLength(2);
    expect(body.notes.join('\n')).toMatch(/package\/link/);
    expect(body.notes.join('\n')).toMatch(/escape\.js/);
  });

  it('gives {} as the manifest when the tarball has no package.json', async () => {
    const bare = await buildTgz({ 'index.js': '' });
    const body = await reanimate(target({ integrity: sriOf(bare) }), { cacheDir, registry: fakeRegistry({ tarball: bare }) });
    expect(body.manifest).toEqual({});
    expect(body.notes.join('\n')).toMatch(/package\.json/);
  });
});

describe('reanimate: every failure reason', () => {
  it('NOT_REGISTRY_SOURCE for git, file and workspace sources, without any request', async () => {
    for (const resolved of ['git+ssh://git@github.com/u/r.git#abc', 'file:../local.tgz', 'packages/ws', 'github:u/r']) {
      const registry = fakeRegistry({ tarball: tgz });
      await expectFailure(reanimate(target({ resolved }), { cacheDir, registry }), 'NOT_REGISTRY_SOURCE');
      expect(registry.calls).toEqual([]);
    }
  });

  it('NO_INTEGRITY offline when the ledger has none', async () => {
    await expectFailure(reanimate(target({ integrity: undefined }), { cacheDir, registry: null }), 'NO_INTEGRITY');
  });

  it('NO_INTEGRITY online when the registry publishes none either', async () => {
    const registry = fakeRegistry({ manifest: { name: 'demo', version: '1.0.0', dist: {} } });
    await expectFailure(reanimate(target({ integrity: undefined }), { cacheDir, registry }), 'NO_INTEGRITY');
  });

  it('OFFLINE_CACHE_MISS offline with an empty cache, mentioning a poisoned entry', async () => {
    await expectFailure(reanimate(target(), { cacheDir, registry: null }), 'OFFLINE_CACHE_MISS');
    await putInCache(integrity, Buffer.from('poisoned'));
    const error = await expectFailure(reanimate(target(), { cacheDir, registry: null }), 'OFFLINE_CACHE_MISS');
    expect(error.message).toMatch(/failed verification/);
  });

  it('INTEGRITY_MISMATCH when the downloaded tarball does not match the ledger', async () => {
    const other = await buildTgz({ ...tree, 'index.js': 'stitched' });
    const error = await expectFailure(reanimate(target(), { cacheDir, registry: fakeRegistry({ tarball: other }) }), 'INTEGRITY_MISMATCH');
    expect(error.message).toContain(integrity);
    expect(error.message).toContain(sriOf(other));
  });

  it('NOT_FOUND when the registry has no such version or tarball', async () => {
    await expectFailure(
      reanimate(target({ integrity: undefined }), { cacheDir, registry: fakeRegistry({ manifest: undefined }) }),
      'NOT_FOUND',
    );
    await expectFailure(
      reanimate(target(), { cacheDir, registry: fakeRegistry({ tarball: new RegistryHttpError(404, `${REG}/x.tgz`) }) }),
      'NOT_FOUND',
    );
  });

  it('FETCH_FAILED on network errors', async () => {
    await expectFailure(
      reanimate(target(), { cacheDir, registry: fakeRegistry({ tarball: new TypeError('fetch failed') }) }),
      'FETCH_FAILED',
    );
    await expectFailure(
      reanimate(target(), { cacheDir, registry: fakeRegistry({ tarball: new RegistryHttpError(503, `${REG}/x.tgz`) }) }),
      'FETCH_FAILED',
    );
    await expectFailure(
      reanimate(target({ integrity: undefined }), { cacheDir, registry: fakeRegistry({ manifest: new Error('ECONNRESET') }) }),
      'FETCH_FAILED',
    );
  });

  it('FETCH_FAILED (not INTEGRITY_MISMATCH) when the registry contradicts its own integrity and the ledger vouched for nothing', async () => {
    const other = await buildTgz({ 'index.js': 'other' });
    const registry = fakeRegistry({ manifest: { name: 'demo', version: '1.0.0', dist: { integrity } }, tarball: other });
    const error = await expectFailure(reanimate(target({ integrity: undefined }), { cacheDir, registry }), 'FETCH_FAILED');
    expect(error.message).toMatch(/its own published integrity/);
  });

  it('CORRUPT_TARBALL when verified bytes are not a readable tarball', async () => {
    const notTar = gzipSync(Buffer.alloc(1024, 0x41));
    await expectFailure(
      reanimate(target({ integrity: sriOf(notTar) }), { cacheDir, registry: fakeRegistry({ tarball: notTar }) }),
      'CORRUPT_TARBALL',
    );
    const badGzip = Buffer.from([0x1f, 0x8b, 0x08, 0, 1, 2, 3, 4]);
    await putInCache(sriOf(badGzip), badGzip);
    await expectFailure(reanimate(target({ integrity: sriOf(badGzip) }), { cacheDir, registry: null }), 'CORRUPT_TARBALL');
  });
});

describe('bundled dependencies', () => {
  const entries = new Map<string, Pick<LedgerEntry, 'inBundle'>>([
    ['node_modules/npm', {}],
    ['node_modules/npm/node_modules/a', { inBundle: true }],
    ['node_modules/npm/node_modules/a/node_modules/@s/b', { inBundle: true }],
    ['node_modules/top-bundled', { inBundle: true }],
    ['node_modules/x', {}],
    ['node_modules/x/node_modules/y', {}],
    ['node_modules/orphan/node_modules/z', { inBundle: true }],
  ]);
  const at = (p: string) => entries.get(p);

  it('locates the nearest ancestor that is not itself bundled', () => {
    expect(locateBundle('node_modules/npm/node_modules/a', at)).toEqual({ bundler: 'node_modules/npm', subpath: 'node_modules/a' });
    expect(locateBundle('node_modules/npm/node_modules/a/node_modules/@s/b', at)).toEqual({
      bundler: 'node_modules/npm',
      subpath: 'node_modules/a/node_modules/@s/b',
    });
  });

  it('does not treat ordinary, top-level or orphaned entries as bundled', () => {
    expect(locateBundle('node_modules/npm', at)).toBeUndefined();
    expect(locateBundle('node_modules/x/node_modules/y', at)).toBeUndefined();
    // A root project's own bundleDependencies are installed from the registry.
    expect(locateBundle('node_modules/top-bundled', at)).toBeUndefined();
    expect(locateBundle('node_modules/orphan/node_modules/z', at)).toBeUndefined();
  });

  it('re-roots the bundled folder of the bundler body', async () => {
    const parentTree: FileTree = {
      'package.json': '{"name":"npm","version":"10.0.0"}',
      'node_modules/a/package.json': '{"name":"a","version":"1.0.0"}',
      'node_modules/a/index.js': 'bundled a',
      'node_modules/a/.gitignore': 'x',
      'node_modules/a/node_modules/@s/b/package.json': '{"name":"@s/b","version":"2.0.0"}',
    };
    const parentTgz = await buildTgz(parentTree);
    const parent = await reanimate({ name: 'npm', version: '10.0.0', integrity: sriOf(parentTgz) }, { cacheDir, registry: fakeRegistry({ tarball: parentTgz }) });

    const a = bundledBody(parent, 'node_modules/a', { name: 'a', version: '1.0.0' });
    expect(a?.files).toEqual(
      fingerprintsOf({
        'package.json': parentTree['node_modules/a/package.json'] ?? '',
        'index.js': 'bundled a',
        '.npmignore': 'x',
        'node_modules/@s/b/package.json': parentTree['node_modules/a/node_modules/@s/b/package.json'] ?? '',
      }),
    );
    expect(a).toMatchObject({ name: 'a', version: '1.0.0', integrity: parent.integrity, source: 'registry', manifest: { name: 'a' } });
    expect(a?.read('index.js')?.toString()).toBe('bundled a');
    expect(a?.read('../package.json')).toBeUndefined();
    expect(a?.notes[0]).toMatch(/bundled inside npm@10\.0\.0/);

    const b = bundledBody(parent, 'node_modules/a/node_modules/@s/b', { name: '@s/b', version: '2.0.0' });
    expect([...(b?.files.keys() ?? [])]).toEqual(['package.json']);
    expect(bundledBody(parent, 'node_modules/missing', { name: 'missing', version: '1.0.0' })).toBeUndefined();
  });
});

describe('reanimate: offline means zero network requests', () => {
  it('never calls fetch, whatever the outcome', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    await putInCache(integrity, tgz);
    expect((await reanimate(target(), { cacheDir, registry: null })).source).toBe('cache');
    await expectFailure(reanimate(target({ integrity: sriOf(Buffer.from('elsewhere')) }), { cacheDir, registry: null }), 'OFFLINE_CACHE_MISS');
    await expectFailure(reanimate(target({ integrity: undefined }), { cacheDir, registry: null }), 'NO_INTEGRITY');
    await expectFailure(reanimate(target({ resolved: 'file:x.tgz' }), { cacheDir, registry: null }), 'NOT_REGISTRY_SOURCE');
    expect(spy).not.toHaveBeenCalled();
  });
});

live('reanimate (live registry)', () => {
  const isOdd = {
    name: 'is-odd',
    version: '3.0.1',
    integrity: 'sha512-CQpnWPrDwmP1+SMHXZhtLtJv90yiyVfluGsX5iNCVkrhQtU3TQHsUWPG9wkdk9Lgd5yNpAg9jQEo90CBaXgWMA==',
    resolved: 'https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz',
  };

  it('reanimates is-odd@3.0.1 from the registry into an empty cache', async () => {
    const registry = createRegistryClient({ registry: 'https://registry.npmjs.org' });
    const body = await reanimate(isOdd, { cacheDir, registry });
    expect(body.source).toBe('registry');
    expect(body.integrity).toBe(isOdd.integrity);
    expect([...body.files.keys()].sort()).toEqual(['LICENSE', 'README.md', 'index.js', 'package.json']);
    expect(body.manifest).toMatchObject({ name: 'is-odd', version: '3.0.1', dependencies: { 'is-number': '^6.0.0' } });
    const index = body.read('index.js');
    expect(index && sha512Hex(index)).toBe(body.files.get('index.js')?.sha512);
    expect(body.notes).toEqual([]);

    // Without a ledger integrity, the registry's own integrity yields the same body.
    const fromRegistry = await reanimate({ name: 'is-odd', version: '3.0.1' }, { cacheDir, registry });
    expect(fromRegistry.integrity).toBe(isOdd.integrity);
    expect(fromRegistry.files).toEqual(body.files);
  });
});
