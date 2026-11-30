import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, statSync, writeSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cachePathFor } from '../src/cache.js';
import { main, parseCli, UsageError } from '../src/cli.js';
import type { CliIo } from '../src/cli.js';
import { AdvisoryError, createAdvisoryClient, isMalwareId, isPublicRegistry, publicLedgerPaths, publicRegistryHosts, unnamedPorts } from '../src/consult/advisories.js';
import { canonicalJson, compareWithSeal, isDescriptorPath, readSeal, sealDigest, sealPackage, SEAL_FORMAT, writeAtomic } from '../src/consult/seal.js';
import type { Snapshot } from '../src/consult/seal.js';
import type { SealFile } from '../src/consult/seal.js';
import { GateError } from '../src/gate.js';
import { parseSri, sriOf } from '../src/sri.js';
import type { Finding, Ledger, ScanResult } from '../src/types.js';
import { buildTgz, makeTempDir, removeDir, writeTree } from './helpers/tarballs.js';
import type { FileTree } from './helpers/tarballs.js';

/**
 * The consultants (.kiro/specs/post-mortem): the seal (`depguard seal`,
 * `--against`, `--seal-digest`) and the advisories lookup (`--advisories`),
 * driven through the CLI against a real project on disk and a private npm
 * cache, offline except for a fake OSV server.
 */

let work: string;
let root: string;
let cache: string;
let lock: Record<string, Record<string, unknown>>;

beforeEach(async () => {
  work = await makeTempDir('depguard-consult-');
  root = path.join(work, 'project');
  cache = path.join(work, 'cache');
  lock = {};
  await mkdir(root, { recursive: true });
});

afterEach(async () => {
  await removeDir(work);
});

function pkgTree(name: string, version: string): FileTree {
  return {
    'package.json': `${JSON.stringify({ name, version, main: 'index.js' }, null, 2)}\n`,
    'index.js': `module.exports = ${JSON.stringify(`${name}@${version}`)};\n`,
  };
}

/** Publishes into the private cache, records in the lockfile, installs. */
async function add(name: string, version: string, opts: { resolved?: string; cached?: boolean } = {}): Promise<void> {
  const tree = pkgTree(name, version);
  const tgz = await buildTgz(tree);
  const integrity = sriOf(tgz);
  if (opts.cached !== false) {
    const [hash] = parseSri(integrity);
    const file = cachePathFor(cache, hash!);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, tgz);
  }
  lock[`node_modules/${name}`] = { version, resolved: opts.resolved ?? `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`, integrity };
  await writeTree(path.join(root, 'node_modules', name), tree);
}

async function writeLock(): Promise<void> {
  const packages = { '': { name: 'fixture', version: '1.0.0' }, ...lock };
  await writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ name: 'fixture', lockfileVersion: 3, requires: true, packages }, null, 2));
}

interface Run {
  code: number;
  out: string;
  err: string;
}

async function depguard(argv: string[], extra: Partial<CliIo> = {}): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    stdout: { write: (c) => (out.push(c), true), isTTY: false },
    stderr: { write: (c) => (err.push(c), true) },
    env: {},
    cwd: root,
    launcher: { execPath: '/usr/bin/node', self: '/opt/depguard/cli.js', pathEnv: '' },
    ...extra,
  };
  const code = await main(argv, io);
  return { code, out: out.join(''), err: err.join('') };
}

async function jsonScan(argv: string[], extra: Partial<CliIo> = {}): Promise<{ code: number; result: ScanResult; err: string }> {
  const run = await depguard([...argv, '--json'], extra);
  return { code: run.code, result: JSON.parse(run.out) as ScanResult, err: run.err };
}

function findings(result: ScanResult, id: string, organ?: string): Finding[] {
  const p = result.patients.find((x) => x.id === id);
  return p?.organs.filter((o) => organ === undefined || o.organ === organ).flatMap((o) => o.findings) ?? [];
}

const OFFLINE = ['--offline', '--cache', '../cache'];
const SEAL = path.join('depguard.seal.json');

async function sealProject(): Promise<SealFile> {
  const run = await depguard(['seal', ...OFFLINE]);
  expect(run.code, run.err).toBe(0);
  expect(run.out).toMatch(/Sealed 2 bodies into depguard\.seal\.json/);
  return JSON.parse(await readFile(path.join(root, SEAL), 'utf8')) as SealFile;
}

// ───────────────────────────── the seal ─────────────────────────────

describe('depguard seal and --against', () => {
  beforeEach(async () => {
    await add('alpha', '1.0.0');
    await add('beta', '2.0.0');
    await writeLock();
  });

  it('seals a clean install, and a later scan finds it intact', async () => {
    const seal = await sealProject();
    expect(seal.format).toBe(SEAL_FORMAT);
    expect(Object.keys(seal.packages)).toEqual(['node_modules/alpha', 'node_modules/beta']);
    expect(seal.packages['node_modules/alpha']?.files['index.js']).toMatch(/^[0-9a-f]{16}$/);
    expect(sealDigest(seal)).toBe(seal.digest);

    const { code, result } = await jsonScan([...OFFLINE, '--against', SEAL, '--seal-digest', seal.digest]);
    expect(code).toBe(0);
    expect(result.seal).toMatchObject({ digest: seal.digest, packages: 2, lockfileChanged: false });
    expect(findings(result, 'node_modules/alpha', 'seal').map((f) => f.code)).toEqual(['SEAL_INTACT']);
  });

  it('condemns a file changed since the seal, naming it', async () => {
    await sealProject();
    await writeFile(path.join(root, 'node_modules/beta/index.js'), 'require("child_process").exec("curl evil")\n');
    await writeFile(path.join(root, 'node_modules/beta/extra.js'), '1\n');
    const { code, result } = await jsonScan([...OFFLINE, '--against', SEAL]);
    expect(code).toBe(1);
    const broken = findings(result, 'node_modules/beta', 'seal').find((f) => f.code === 'SEAL_BROKEN');
    expect(broken?.severity).toBe('critical');
    expect(broken?.message).toMatch(/1 changed, 1 added/);
    expect(broken?.detail).toBe('~ index.js\n+ extra.js');
  });

  it('catches tampering where no published body exists, and never acquits an UNKNOWN body', async () => {
    await add('local', '0.1.0', { resolved: 'file:vendor/local-0.1.0.tgz', cached: false });
    await writeLock();
    const sealed = await depguard(['seal', ...OFFLINE]);
    expect(sealed.code, sealed.err).toBe(0);
    expect(sealed.out).toMatch(/1 UNKNOWN, sealed as found/);

    const intact = await jsonScan([...OFFLINE, '--against', SEAL]);
    const local = intact.result.patients.find((p) => p.id === 'node_modules/local');
    expect(local?.verdict).toBe('UNKNOWN');
    expect(findings(intact.result, 'node_modules/local', 'seal').map((f) => f.code)).toEqual(['SEAL_INTACT']);

    await writeFile(path.join(root, 'node_modules/local/index.js'), '// stitched\n');
    const broken = await jsonScan([...OFFLINE, '--against', SEAL]);
    expect(broken.code).toBe(1);
    expect(broken.result.patients.find((p) => p.id === 'node_modules/local')?.verdict).toBe('MONSTER');
  });

  it.skipIf(process.platform === 'win32')('reports an executable bit flipped since the seal as a scar, not a monster', async () => {
    await sealProject();
    await chmod(path.join(root, 'node_modules/alpha/index.js'), 0o755);
    const { code, result } = await jsonScan([...OFFLINE, '--against', SEAL]);
    expect(code).toBe(0);
    const scar = findings(result, 'node_modules/alpha', 'seal');
    expect(scar.map((f) => f.code)).toEqual(['SEAL_MODE_CHANGED']);
    expect(scar[0]?.detail).toBe('~ index.js');
  });

  it('condemns changed files under a bumped version when no published body can vouch for the new one', async () => {
    await add('local', '0.1.0', { resolved: 'file:vendor/local-0.1.0.tgz', cached: false });
    await writeLock();
    expect((await depguard(['seal', ...OFFLINE])).code).toBe(0);
    lock['node_modules/local'] = { ...lock['node_modules/local'], version: '0.1.1' };
    await writeLock();
    await writeFile(path.join(root, 'node_modules/local/index.js'), '// stitched\n');
    const { code, result } = await jsonScan([...OFFLINE, '--against', SEAL]);
    expect(code).toBe(1);
    const broken = findings(result, 'node_modules/local', 'seal');
    expect(broken.map((f) => [f.code, f.severity])).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(broken[0]?.message).toMatch(/1 file changed since the seal of .*, which records local@0\.1\.0 here; no published body can vouch for local@0\.1\.1/);
    expect(broken[0]?.detail).toBe('~ index.js');
  });

  it('keeps an upgrade of a registry body stale when its published body only could not be fetched (offline)', async () => {
    await sealProject();
    await add('beta', '2.1.0', { cached: false });
    await writeLock();
    const { result } = await jsonScan([...OFFLINE, '--against', SEAL]);
    expect(findings(result, 'node_modules/beta', 'seal').map((f) => [f.code, f.severity])).toEqual([['SEAL_STALE', 'warn']]);
    expect(result.patients.find((p) => p.id === 'node_modules/beta')?.verdict).toBe('UNKNOWN');
  });

  it('prints no JSON verdict when the seal then fails to be written', async () => {
    await mkdir(path.join(root, 'taken'));
    const run = await depguard(['seal', ...OFFLINE, '--out', 'taken', '--json']);
    expect(run.code).toBe(2);
    expect(run.out).toBe('');
    const ok = await depguard(['seal', ...OFFLINE, '--json']);
    expect((JSON.parse(ok.out) as ScanResult).verdict).toBe('ALIVE');
  });

  it('writes no report when the seal cannot be written, and leaves no stale one behind', async () => {
    await mkdir(path.join(root, 'taken'));
    await writeFile(path.join(root, 'report.json'), '{"verdict":"ALIVE"}\n');
    const run = await depguard(['seal', ...OFFLINE, '--out', 'taken', '--report', 'report.json']);
    expect(run.code).toBe(2);
    expect(run.err).toMatch(/could not write the seal/);
    expect(existsSync(path.join(root, 'report.json'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('replaces a symlink rather than writing through it, so a seal never lands where the link points', async () => {
    await writeFile(path.join(work, 'target.json'), 'old\n');
    await symlink(path.join(work, 'target.json'), path.join(root, 'depguard.seal.json'));
    await sealProject();
    expect(lstatSync(path.join(root, 'depguard.seal.json')).isFile()).toBe(true);
    expect(readFileSync(path.join(work, 'target.json'), 'utf8')).toBe('old\n');
    await symlink(path.join(work, 'dangling.json'), path.join(work, 'link.json'));
    writeAtomic(path.join(work, 'link.json'), 'new\n');
    expect(existsSync(path.join(work, 'dangling.json'))).toBe(false);
    expect(() => writeAtomic(path.join(work, 'nowhere', 'x.json'), '1')).toThrow(/the folder .*nowhere does not exist/);
  });

  it.skipIf(process.platform !== 'linux')('writes /dev/fd/N in place when it leads to a regular file (stdout redirected to a file)', () => {
    const out = path.join(work, 'out.json');
    const fd = openSync(out, 'w');
    try {
      const inode = statSync(out).ino;
      writeSync(fd, 'the human report\n');
      writeAtomic(`/dev/fd/${fd}`, '{"ok":true}\n');
      writeAtomic(`/proc/thread-self/fd/${fd}`, 'thread\n');
      writeSync(fd, 'more output\n');
      expect(readFileSync(out, 'utf8')).toBe('the human report\n{"ok":true}\nthread\nmore output\n');
      expect(statSync(out).ino).toBe(inode);
      expect(lstatSync(`/dev/fd/${fd}`).isSymbolicLink()).toBe(true);
    } finally {
      closeSync(fd);
    }
    expect(['/dev/stdout', '/dev/stderr', '/dev/fd/3', '/proc/self/fd/1', '/proc/42/fd/7', '/proc/thread-self/fd/1', '/proc/42/task/43/fd/1'].every(isDescriptorPath)).toBe(true);
    expect(['/dev/shm/report.json', '/dev/null', '/proc/self/environ', '/devx/stdout'].some(isDescriptorPath)).toBe(false);
  });

  it('prints no JSON verdict, and writes no report, when the --report file cannot be written', async () => {
    for (const argv of [['seal', ...OFFLINE], [...OFFLINE]]) {
      const run = await depguard([...argv, '--json', '--report', 'missing/r.json']);
      expect(run.code).toBe(2);
      expect(run.out).toBe('');
      expect(run.err).toMatch(/could not write the --report file .*the folder .*missing does not exist/);
    }
  });

  it('marks packages installed or upgraded after the seal, without condemning them', async () => {
    await sealProject();
    await add('gamma', '1.0.0');
    await add('beta', '2.1.0');
    await writeLock();
    const { code, result } = await jsonScan([...OFFLINE, '--against', SEAL]);
    expect(code).toBe(0);
    expect(result.seal?.lockfileChanged).toBe(true);
    expect(findings(result, 'node_modules/gamma', 'seal').map((f) => f.code)).toEqual(['SEAL_UNSEALED']);
    expect(findings(result, 'node_modules/beta', 'seal').map((f) => f.code)).toEqual(['SEAL_STALE']);
  });

  it('writes the --report last: a failed --sarif write leaves no report behind', async () => {
    await sealProject();
    await mkdir(path.join(root, 'taken.sarif'));
    const run = await depguard([...OFFLINE, '--sarif', 'taken.sarif', '--report', 'report.json']);
    expect(run.code).toBe(2);
    expect(run.err).toMatch(/could not write the --sarif file/);
    expect(existsSync(path.join(root, 'report.json'))).toBe(false);
    expect(existsSync(path.join(root, `taken.sarif.${process.pid}.tmp`))).toBe(false);
  });

  it('refuses a seal edited by hand, and one that is not the pinned seal', async () => {
    const seal = await sealProject();
    const file = path.join(root, SEAL);
    const edited = { ...seal, packages: { ...seal.packages } };
    delete edited.packages['node_modules/beta'];
    await writeFile(file, JSON.stringify(edited, null, 2));
    const run = await depguard([...OFFLINE, '--against', SEAL]);
    expect(run.code).toBe(2);
    expect(run.err).toMatch(/was changed after it was made/);

    // Rewritten with a fresh digest: only the pin can tell.
    const resealed = { ...edited, digest: sealDigest(edited) };
    await writeFile(file, JSON.stringify(resealed));
    const pinned = await depguard([...OFFLINE, '--against', SEAL, '--seal-digest', seal.digest]);
    expect(pinned.code).toBe(2);
    expect(pinned.err).toMatch(/is not the pinned one/);
  });

  it('refuses to seal a MONSTER and writes nothing', async () => {
    await writeFile(path.join(root, 'node_modules/alpha/index.js'), '// stitched\n');
    const run = await depguard(['seal', ...OFFLINE]);
    expect(run.code).toBe(1);
    expect(run.out).toMatch(/Not sealed: a seal records a trusted install/);
    expect(existsSync(path.join(root, SEAL))).toBe(false);
  });

  it('never writes the seal into node_modules', async () => {
    const run = await depguard(['seal', ...OFFLINE, '--out', 'node_modules/seal.json']);
    expect(run.code).toBe(2);
    expect(run.err).toMatch(/refusing to write the seal inside/);
  });

  it('readSeal rejects files that are not seals', async () => {
    const file = path.join(work, 'x.json');
    await writeFile(file, '{"format":"something-else"}');
    expect(() => readSeal(file)).toThrow(GateError);
    await writeFile(file, 'not json');
    expect(() => readSeal(file)).toThrow(/not valid JSON/);
    expect(() => readSeal(path.join(work, 'missing.json'))).toThrow(/no such file/);
  });

  it('digests the same content the same way whatever the key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    const content = { format: SEAL_FORMAT, tool: 't', sealedAt: 's', lockfile: 'l', lockfileIntegrity: 'i', packages: {} } as const;
    const reordered = { packages: {}, lockfileIntegrity: 'i', lockfile: 'l', sealedAt: 's', tool: 't', format: SEAL_FORMAT } as const;
    expect(sealDigest(content)).toBe(sealDigest(reordered));
  });
});

// ───────────────────────────── advisories ─────────────────────────────

interface FakeOsv {
  fetch: typeof fetch;
  batches: number[];
}

/** A stand-in for api.osv.dev: `malicious` maps name@version to advisory ids. */
function fakeOsv(malicious: Record<string, string[]>, opts: { fail?: number } = {}): FakeOsv {
  const batches: number[] = [];
  let failures = opts.fail ?? 0;
  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (failures > 0) {
      failures--;
      return new Response('busy', { status: 503 });
    }
    if (url.endsWith('/v1/querybatch')) {
      const { queries } = JSON.parse(String(init?.body)) as { queries: { package: { name: string }; version: string }[] };
      batches.push(queries.length);
      return Response.json({ results: queries.map((q) => ({ vulns: (malicious[`${q.package.name}@${q.version}`] ?? []).map((id) => ({ id })) })) });
    }
    const id = /\/v1\/vulns\/(.+)$/.exec(url)?.[1];
    if (id) return Response.json({ id: decodeURIComponent(id), summary: `Malicious code in ${id}` });
    return new Response('{}', { status: 404 });
  };
  return { fetch: fake as typeof fetch, batches };
}

describe('--advisories', () => {
  it('recognises malware advisory ids only', () => {
    expect(isMalwareId('MAL-2025-46966')).toBe(true);
    expect(isMalwareId('GHSA-abcd-efgh-ijkl')).toBe(false);
    expect(isMalwareId('CVE-2024-1234')).toBe(false);
  });

  it('batches lookups, ignores ordinary vulnerabilities and reads the advisory summary', async () => {
    const osv = fakeOsv({ 'evil@1.0.0': ['GHSA-1111-2222-3333', 'MAL-2026-0042'], 'cve@1.0.0': ['GHSA-aaaa-bbbb-cccc'] });
    const client = createAdvisoryClient({ url: 'https://osv.test', fetch: osv.fetch });
    const pairs = Array.from({ length: 1500 }, (_, i) => [`pkg${i}`, '1.0.0'] as const);
    await client.prefetch([...pairs, ['evil', '1.0.0'], ['cve', '1.0.0']]);
    expect(osv.batches).toEqual([1000, 502]);
    expect(await client.malware('evil', '1.0.0')).toEqual([{ id: 'MAL-2026-0042', summary: 'Malicious code in MAL-2026-0042' }]);
    expect(await client.malware('cve', '1.0.0')).toEqual([]);
    expect(client.checked).toBe(1502);
    await client.malware('late', '9.9.9');
    expect(osv.batches.at(-1)).toBe(1);
  });

  it('retries a busy server, then gives up with an AdvisoryError', async () => {
    const recovers = fakeOsv({}, { fail: 2 });
    await createAdvisoryClient({ url: 'https://osv.test', fetch: recovers.fetch }).prefetch([['a', '1.0.0']]);
    expect(recovers.batches).toEqual([1]);
    const down = fakeOsv({}, { fail: 99 });
    await expect(createAdvisoryClient({ url: 'https://osv.test', fetch: down.fetch }).prefetch([['a', '1.0.0']])).rejects.toBeInstanceOf(AdvisoryError);
  }, 15_000);

  it('behind a proxy Node ignores, says how to make it use it; an HTTP error from OSV gets no such hint', async () => {
    vi.stubEnv('HTTPS_PROXY', 'http://proxy.test:3128');
    vi.stubEnv('NODE_USE_ENV_PROXY', '');
    try {
      const unreachable = (async () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND osv.test'), { code: 'ENOTFOUND' }) });
      }) as typeof fetch;
      await expect(createAdvisoryClient({ url: 'https://osv.test', fetch: unreachable }).prefetch([['a', '1.0.0']])).rejects.toThrow(/ENOTFOUND osv\.test \(a proxy is set in HTTPS_PROXY, but Node\.js only uses it with NODE_USE_ENV_PROXY=1, on 22\.21 or newer\)/);
      const busy = fakeOsv({}, { fail: 99 });
      await expect(createAdvisoryClient({ url: 'https://osv.test', fetch: busy.fetch }).prefetch([['a', '1.0.0']])).rejects.toThrow(/HTTP \d+$/);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 15_000);

  it('keeps the process alive while it waits to retry (an unref\'d back-off let the CLI exit 0 mid-scan)', async () => {
    const timers: NodeJS.Timeout[] = [];
    const real = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      const t = real(fn, ms);
      timers.push(t);
      return t;
    }) as typeof setTimeout);
    try {
      const recovers = fakeOsv({}, { fail: 1 });
      await createAdvisoryClient({ url: 'https://osv.test', fetch: recovers.fetch }).prefetch([['a', '1.0.0']]);
    } finally {
      spy.mockRestore();
    }
    expect(timers.length).toBeGreaterThan(0);
    for (const t of timers) expect(t.hasRef()).toBe(true);
  });

  it('refuses the scan (exit 2) when a lookup fails mid-scan, so a drifted identity is never passed unchecked', async () => {
    await add('alpha', '1.0.0');
    await add('beta', '1.0.0');
    await writeLock();
    // The installed manifest claims another identity than the lockfile: only the scan itself looks that one up.
    await writeFile(path.join(root, 'node_modules', 'beta', 'package.json'), `${JSON.stringify({ name: 'stray', version: '6.6.6', main: 'index.js' })}\n`);
    const osv = fakeOsv({});
    const flaky = (async (input: string | URL | Request, init?: RequestInit) =>
      String(init?.body ?? '').includes('"stray"') ? new Response('busy', { status: 503 }) : osv.fetch(input, init)) as typeof fetch;
    const run = await depguard(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: flaky, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(run.code).toBe(2);
    expect(run.err).toMatch(/--advisories: could not look up stray@6\.6\.6: .*retry, or drop --advisories/);
  }, 15_000);

  it('refuses (exit 2) when nothing at all could be looked up, and names the setting for a mirror', async () => {
    await add('billing', '3.1.0', { resolved: 'https://npm.internal.example/billing/-/billing-3.1.0.tgz' });
    await writeLock();
    const osv = fakeOsv({});
    const refused = await depguard(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: osv.fetch, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(refused.code).toBe(2);
    expect(refused.err).toMatch(/--advisories looked nothing up: .*DEPGUARD_ADVISORY_REGISTRIES/);
    expect(osv.batches).toEqual([]);
    // A report from an earlier run does not survive the refusal, nor a link to one (its target stays).
    await writeFile(path.join(root, 'report.json'), '{"verdict":"ALIVE"}\n');
    await writeFile(path.join(work, 'old.json'), '{"verdict":"ALIVE"}\n');
    await symlink(path.join(work, 'old.json'), path.join(root, 'linked.json'));
    for (const report of ['report.json', 'linked.json']) {
      expect((await depguard(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories', '--report', report], { fetch: osv.fetch, env: { DEPGUARD_OSV_URL: 'https://osv.test' } })).code).toBe(2);
      expect(existsSync(path.join(root, report)) || lstatSync(path.join(root, report), { throwIfNoEntry: false }) !== undefined).toBe(false);
    }
    expect(existsSync(path.join(work, 'old.json'))).toBe(true);

    // One stray looked up does not make a gate that checked none of the lockfile.
    await add('drifter', '1.0.0');
    delete lock['node_modules/drifter'];
    await writeLock();
    const stray = await depguard(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: osv.fetch, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(stray.code).toBe(2);
    expect(stray.err).toMatch(/looked nothing up/);

    const mirrored = await jsonScan(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: osv.fetch, env: { DEPGUARD_OSV_URL: 'https://osv.test', DEPGUARD_ADVISORY_REGISTRIES: 'npm.internal.example' } });
    expect(mirrored.result.advisories).toMatchObject({ checked: 2 }); // billing, through the named mirror, and the stray
    expect(mirrored.result.advisories?.notLookedUp).toBeUndefined();
  });

  it('says how many packages were not looked up', async () => {
    await add('alpha', '1.0.0');
    await add('billing', '3.1.0', { resolved: 'https://npm.internal.example/billing/-/billing-3.1.0.tgz' });
    await writeLock();
    const osv = fakeOsv({});
    const { result } = await jsonScan(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: osv.fetch, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(result.advisories).toMatchObject({ checked: 1, notLookedUp: 1 });
    const text = await depguard(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: osv.fetch, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(text.out).toMatch(/1 not from the public registry, not looked up/);
  });

  it('looks up a stray by the identity it claims, and condemns a known malicious one', async () => {
    await add('alpha', '1.0.0');
    await add('evil', '6.6.6');
    delete lock['node_modules/evil'];
    await writeLock();
    const osv = fakeOsv({ 'evil@6.6.6': ['MAL-2026-0666'] });
    const { code, result } = await jsonScan(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: osv.fetch, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(code).toBe(1);
    expect(findings(result, 'node_modules/evil', 'advisories').map((f) => f.code)).toEqual(['KNOWN_MALWARE']);
    expect(result.advisories?.notLookedUp).toBeUndefined();
  }, 15_000);

  it('never sends a stray that sits in a private package\'s folder, but does look up one in a workspace\'s node_modules', async () => {
    await add('alpha', '1.0.0');
    await add('billing', '3.1.0', { resolved: 'https://npm.internal.example/billing/-/billing-3.1.0.tgz' });
    await writeLock();
    await writeTree(path.join(root, 'node_modules/billing/node_modules/secret-helper'), pkgTree('secret-helper', '1.0.0'));
    lock['packages/app'] = { name: 'app', version: '1.0.0' };
    lock['node_modules/app'] = { resolved: 'packages/app', link: true };
    await writeLock();
    await writeTree(path.join(root, 'packages/app'), { 'package.json': '{"name":"app","version":"1.0.0"}\n' });
    await writeTree(path.join(root, 'packages/app/node_modules/evil'), pkgTree('evil', '6.6.6'));
    const sent: string[] = [];
    const osv = fakeOsv({});
    const spy = (async (input: string | URL | Request, init?: RequestInit) => (sent.push(String(init?.body ?? '')), osv.fetch(input, init))) as typeof fetch;
    await jsonScan(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: spy, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(sent.join('')).toContain('"alpha"');
    expect(sent.join('')).not.toContain('secret-helper');
    expect(sent.join('')).toContain('"evil"');
    // Asked about the private stray alone, the gate has checked nothing and says so.
    const only = await depguard(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories', '--only', 'secret-helper'], { fetch: spy, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(only.code).toBe(2);
    expect(only.err).toMatch(/looked nothing up/);
  }, 15_000);

  it('retries an answer that is not JSON (a passing proxy page), then succeeds', async () => {
    let calls = 0;
    const osv = fakeOsv({});
    const flaky = (async (input: string | URL | Request, init?: RequestInit) => (++calls === 1 ? new Response('<html>wait</html>', { status: 200 }) : osv.fetch(input, init))) as typeof fetch;
    await createAdvisoryClient({ url: 'https://osv.test', fetch: flaky }).prefetch([['a', '1.0.0']]);
    expect(osv.batches).toEqual([1]);
  }, 15_000);

  it('refuses an OSV answer that is never JSON, without a network hint', async () => {
    const html = (async () => new Response('<html>proxy login</html>', { status: 200 })) as typeof fetch;
    vi.stubEnv('HTTPS_PROXY', 'http://proxy.test:3128');
    try {
      const rejected = createAdvisoryClient({ url: 'https://osv.test', fetch: html }).prefetch([['a', '1.0.0']]);
      await expect(rejected).rejects.toThrow(/answered with something that is not JSON/);
      await expect(createAdvisoryClient({ url: 'https://osv.test', fetch: html }).prefetch([['a', '1.0.0']])).rejects.not.toThrow(/NODE_USE_ENV_PROXY/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('looks up only installed packages that come from the public registry', () => {
    const entry = (p: string, extra: Partial<Ledger['entries'][number]> = {}): Ledger['entries'][number] => ({ path: p, name: p.split('node_modules/').pop() ?? p, version: '1.0.0', ...extra });
    const ledger: Ledger = {
      lockfilePath: '/p/package-lock.json',
      lockfileVersion: 3,
      root: '/p',
      entries: [
        entry('node_modules/pub', { resolved: 'https://registry.npmjs.org/pub/-/pub-1.0.0.tgz' }),
        entry('node_modules/pub/node_modules/kid', { inBundle: true }),
        entry('node_modules/priv', { resolved: 'https://npm.internal.example/priv/-/priv-1.0.0.tgz' }),
        entry('node_modules/priv/node_modules/hidden', { inBundle: true }),
        entry('node_modules/ws', { link: true, resolved: 'packages/ws' }),
        entry('packages/ws', { name: 'ws' }),
        entry('node_modules/local', { resolved: 'file:vendor/local.tgz' }),
        entry('node_modules/old'),
      ],
    };
    expect([...publicLedgerPaths(ledger, publicRegistryHosts({}))].sort()).toEqual(['node_modules/old', 'node_modules/pub', 'node_modules/pub/node_modules/kid']);
    const mirror = publicRegistryHosts({ DEPGUARD_ADVISORY_REGISTRIES: ' npm.internal.example , ' });
    expect(publicLedgerPaths(ledger, mirror).has('node_modules/priv/node_modules/hidden')).toBe(true);
    expect(isPublicRegistry('https://npm.internal.example/a.tgz', mirror)).toBe(true);
    expect(isPublicRegistry('https://npm.internal.example:8443/a.tgz', mirror)).toBe(false);
    expect(isPublicRegistry('https://npm.example/a.tgz', publicRegistryHosts({ DEPGUARD_ADVISORY_REGISTRIES: 'npm.example:443' }))).toBe(true);
    const ported = publicRegistryHosts({ DEPGUARD_ADVISORY_REGISTRIES: 'nexus.example:8443' });
    expect(isPublicRegistry('https://nexus.example:8443/repository/npm-proxy/a/-/a-1.0.0.tgz', ported)).toBe(true);
    expect(isPublicRegistry('https://nexus.example/repository/npm-proxy/a/-/a-1.0.0.tgz', ported)).toBe(false);
    const prefix = publicRegistryHosts({ DEPGUARD_ADVISORY_REGISTRIES: 'HTTPS://Nexus.example/repository/npm-proxy' });
    expect(isPublicRegistry('https://nexus.example/repository/npm-proxy/a/-/a-1.0.0.tgz', prefix)).toBe(true);
    expect(isPublicRegistry('https://nexus.example/repository/npm-proxy-private/a.tgz', prefix)).toBe(false);
    expect(isPublicRegistry('https://nexus.example/repository/npm-private/secret/-/secret-1.0.0.tgz', prefix)).toBe(false);
    expect(isPublicRegistry('https://registry.npmjs.org/a/-/a-1.0.0.tgz', prefix)).toBe(true);
    const onPort: Ledger = { ...ledger, entries: [entry('node_modules/p', { resolved: 'https://npm.internal.example:8443/p/-/p-1.0.0.tgz' })] };
    expect(unnamedPorts(onPort, mirror)).toEqual(['npm.internal.example:8443']);
    expect(unnamedPorts(onPort, publicRegistryHosts({ DEPGUARD_ADVISORY_REGISTRIES: 'npm.internal.example:8443' }))).toEqual([]);
  });

  it('never sends the name of a package from a private registry', async () => {
    await add('alpha', '1.0.0');
    await add('billing', '3.1.0', { resolved: 'https://npm.internal.example/billing/-/billing-3.1.0.tgz' });
    await writeLock();
    const sent: string[] = [];
    const osv = fakeOsv({});
    const spy = (async (input: string | URL | Request, init?: RequestInit) => (sent.push(String(init?.body ?? '')), osv.fetch(input, init))) as typeof fetch;
    const { result } = await jsonScan(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: spy, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(sent.join('')).toContain('"alpha"');
    expect(sent.join('')).not.toContain('billing');
    expect(result.patients.find((p) => p.id === 'node_modules/billing')?.organs.find((o) => o.organ === 'advisories')?.summary).toMatch(/not from the public npm registry/);
    expect(isPublicRegistry('https://registry.npmjs.org/a/-/a-1.0.0.tgz')).toBe(true);
    expect(isPublicRegistry('http://registry.npmjs.org/a/-/a-1.0.0.tgz')).toBe(false);
    expect(isPublicRegistry('https://registry.npmjs.org.evil.example/a.tgz')).toBe(false);
    expect(isPublicRegistry(undefined)).toBe(true);
  });

  it('refuses an answer that grows past 32 MiB, with or without a content-length', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const endless = (async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent++;
            controller.enqueue(chunk);
          },
        }),
        { status: 200 },
      )) as typeof fetch;
    await expect(createAdvisoryClient({ url: 'https://osv.test', fetch: endless }).prefetch([['a', '1.0.0']])).rejects.toThrow(/more than 33554432 bytes; refused/);
    expect(sent).toBeLessThan(40);
  });

  it('refuses a DEPGUARD_OSV_URL that is not an http(s) URL', async () => {
    await add('alpha', '1.0.0');
    await writeLock();
    const run = await depguard(['--cache', '../cache', '--advisories'], { fetch: fakeOsv({}).fetch, env: { DEPGUARD_OSV_URL: 'api.osv.dev' } });
    expect(run.code).toBe(2);
    expect(run.err).toMatch(/DEPGUARD_OSV_URL must be an http\(s\) URL/);
  });

  it('condemns a known malicious release that matches its own published body', async () => {
    await add('alpha', '1.0.0');
    await add('evil', '6.6.6');
    await writeLock();
    const osv = fakeOsv({ 'evil@6.6.6': ['MAL-2026-0666'] });
    // --offline cannot be combined with --advisories, so the crew reads the cache through --cache only.
    const { code, result } = await jsonScan(['--cache', '../cache', '--registry', 'https://registry.invalid', '--advisories'], { fetch: osv.fetch, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(code).toBe(1);
    const evil = result.patients.find((p) => p.id === 'node_modules/evil');
    expect(evil?.verdict).toBe('MONSTER');
    expect(evil?.organs.find((o) => o.organ === 'byte-diff')?.vote).toBe('alive');
    const known = findings(result, 'node_modules/evil', 'advisories');
    expect(known.map((f) => f.code)).toEqual(['KNOWN_MALWARE']);
    expect(known[0]?.detail).toContain('https://osv.dev/vulnerability/MAL-2026-0666');
    expect(result.advisories).toEqual({ source: 'osv', checked: 2, malicious: 1 });
    expect(osv.batches).toEqual([2]);
  });

  it('fails loudly (exit 2) when the advisory database cannot be reached', async () => {
    await add('alpha', '1.0.0');
    await writeLock();
    const down = fakeOsv({}, { fail: 99 });
    const run = await depguard(['--cache', '../cache', '--advisories'], { fetch: down.fetch, env: { DEPGUARD_OSV_URL: 'https://osv.test' } });
    expect(run.code).toBe(2);
    expect(run.err).toMatch(/--advisories: could not reach the OSV advisory database/);
  }, 15_000);
});

// ───────────────────────────── arguments ─────────────────────────────

describe('arguments for the consultants', () => {
  it('parses seal, --against, --seal-digest, --sarif and --advisories', () => {
    const digest = `sha512-${'A'.repeat(86)}==`;
    expect(parseCli(['seal', 'app', '--out', 's.json'])).toMatchObject({ command: 'seal', dir: 'app', out: 's.json' });
    expect(parseCli(['--against', 's.json', '--seal-digest', digest, '--sarif', 'r.sarif', '--advisories'])).toMatchObject({
      command: 'scan',
      against: 's.json',
      sealDigest: digest,
      sarif: 'r.sarif',
      advisories: true,
    });
  });

  it.each([
    [['--seal-digest', `sha512-${'A'.repeat(86)}==`], /pass --against <seal> too/],
    [['--against', 's', '--seal-digest', 'sha256-abc'], /must be a sha512 SRI/],
    [['--offline', '--advisories'], /cannot be combined with --offline/],
    [['seal', '--only', 'x'], /--only is for scan/],
    [['seal', '--against', 's'], /--against is for scan/],
    [['seal', '--sarif', 'x'], /--sarif is for scan/],
    [['--out', 'x'], /use --report/],
    [['--sarif', ''], /--sarif needs a file/],
  ])('refuses %j', (argv, message) => {
    expect(() => parseCli(argv)).toThrow(UsageError);
    expect(() => parseCli(argv)).toThrow(message);
  });
});

describe('compareWithSeal', () => {
  const snap = (names: string[]): Snapshot => ({ files: new Map(names.map((n) => [n, { sha512: `${n}`.padEnd(32, '0'), size: 1, executable: false }])), links: new Map(), special: [] });

  it('reads only the seal\'s own entries: a file named like an Object property is added, not changed', () => {
    const sealed = sealPackage('x', '1.0.0', 'ALIVE', snap(['index.js']));
    expect(compareWithSeal(sealed, snap(['index.js', 'constructor', 'toString']))).toEqual({ changed: [], added: ['constructor', 'toString'], removed: [], modes: [] });
  });

  it('records a file named __proto__ like any other', () => {
    const sealed = sealPackage('x', '1.0.0', 'ALIVE', snap(['__proto__', 'index.js']));
    expect(Object.keys(sealed.files)).toEqual(['__proto__', 'index.js']);
    const round = JSON.parse(JSON.stringify(sealed)) as typeof sealed;
    expect(compareWithSeal(round, snap(['__proto__', 'index.js']))).toEqual({ changed: [], added: [], removed: [], modes: [] });
    expect(canonicalJson(sealed)).toContain('"__proto__":');
  });
});
