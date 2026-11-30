import { existsSync, readFileSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { x as untar } from 'tar';
import { describe, expect, it, vi } from 'vitest';
import { cachePathFor, defaultCacheDir } from '../src/cache.js';
import { parseSri } from '../src/sri.js';
import { extractFile, gunzipTarball, indexTarball, InflatedTar, inflateTarball, inflateTarballSync, normalizeEntryPath, TarballError } from '../src/tarball.js';
import type { FileFingerprint } from '../src/types.js';
import { buildTgz, fingerprintsOf, makeTempDir, nodeTarIndex, paxRecords, rawTar, removeDir, sha512Hex } from './helpers/tarballs.js';
import type { FileTree, RawTarEntry } from './helpers/tarballs.js';

/** Our index must agree with node-tar (npm's extractor) on every well-formed archive. */
async function expectAgreesWithNodeTar(tgz: Buffer): Promise<void> {
  const ours = indexTarball(tgz);
  const reference = await nodeTarIndex(tgz);
  expect(ours.files).toEqual(reference.files);
}

const fp = (content: string) => ({ sha512: sha512Hex(content), size: Buffer.byteLength(content) });

describe('indexTarball on node-tar archives', () => {
  const tree: FileTree = {
    'package.json': '{"name":"x","version":"1.0.0"}',
    'index.js': 'module.exports = 1;\n',
    'lib/deep/a.js': 'a',
    'empty.txt': '',
    'bin/cli': Buffer.from([0, 1, 2, 255]),
    [`long/${'d'.repeat(90)}/${'f'.repeat(110)}.js`]: 'pax path',
    [`${'p'.repeat(60)}/${'q'.repeat(60)}/r.js`]: 'ustar prefix path',
  };

  it('fingerprints exactly the regular files, stripping "package/"', async () => {
    const tgz = await buildTgz(tree);
    const index = indexTarball(tgz);
    expect(index.files).toEqual(fingerprintsOf(tree));
    expect(index.skipped).toEqual([]);
    await expectAgreesWithNodeTar(tgz);
  });

  it('strips the first component whatever it is (e.g. @types use "node/")', async () => {
    const tgz = await buildTgz(tree, { top: 'node' });
    expect(indexTarball(tgz).files).toEqual(fingerprintsOf(tree));
  });

  it('accepts uncompressed tar input', async () => {
    const tar = await buildTgz(tree, { gzip: false });
    expect(tar[0]).not.toBe(0x1f);
    expect(indexTarball(tar).files).toEqual(fingerprintsOf(tree));
    expect(gunzipTarball(tar)).toBe(tar);
  });
});

describe('indexTarball header handling (hand-crafted, checked against node-tar)', () => {
  const check = async (entries: RawTarEntry[], expected: Record<string, string>) => {
    const tar = rawTar(entries);
    const want = new Map(Object.entries(expected).map(([k, v]) => [k, fp(v)]));
    expect(indexTarball(tar).files).toEqual(want);
    expect(indexTarball(gzipSync(tar)).files).toEqual(want);
    await expectAgreesWithNodeTar(tar);
  };

  it('joins the ustar prefix (POSIX magic only)', async () => {
    await check([{ name: 'b.js', prefix: 'package/a', body: 'posix' }], { 'a/b.js': 'posix' });
    await check([{ name: 'package/b.js', prefix: 'ignored', magic: 'gnu', body: 'gnu' }], { 'b.js': 'gnu' });
  });

  it('honours GNU long names (L) and old GNU long names (N)', async () => {
    const long = `package/${'x'.repeat(150)}/file.js`;
    await check(
      [
        { name: '././@LongLink', type: 'L', body: `${long}\0` },
        { name: long.slice(0, 99), body: 'long' },
        { name: 'package/after.js', body: 'after' },
      ],
      { [long.slice('package/'.length)]: 'long', 'after.js': 'after' },
    );
    await check(
      [
        { name: '././@LongLink', type: 'N', body: 'package/n.js' },
        { name: 'package/wrong.js', body: 'n' },
      ],
      { 'n.js': 'n' },
    );
  });

  it('honours pax x path and size, which beat the ustar name and prefix', async () => {
    await check(
      [
        { name: 'PaxHeader/x', type: 'x', body: paxRecords({ path: 'package/real/name.js', size: '3' }) },
        { name: 'decoy.js', prefix: 'package/decoy', size: 9999, body: 'abc' },
        { name: 'package/next.js', body: 'next' },
      ],
      { 'real/name.js': 'abc', 'next.js': 'next' },
    );
  });

  it('applies a pax g size to later entries but never a global path', async () => {
    await check(
      [
        { name: 'pax_global_header', type: 'g', body: paxRecords({ path: 'package/global.js', size: '2' }) },
        { name: 'package/one.js', size: 0, body: 'ab' },
        { name: 'package/two.js', size: 0, body: 'cd' },
      ],
      { 'one.js': 'ab', 'two.js': 'cd' },
    );
  });

  it('never applies a pending pax size to an intervening meta header', async () => {
    await check(
      [
        { name: 'PaxHeader/x', type: 'x', body: paxRecords({ size: '4' }) },
        { name: '././@LongLink', type: 'L', body: 'package/smuggled-name.js' },
        { name: 'package/short.js', size: 99, body: 'data' },
      ],
      { 'smuggled-name.js': 'data' },
    );
  });

  it('reads base-256 sizes, old-style and contiguous files', async () => {
    await check(
      [
        { name: 'package/b256.js', base256Size: true, body: 'big' },
        { name: 'package/old.js', type: '\0', body: 'old' },
        { name: 'package/contig.js', type: '7', body: 'contig' },
      ],
      { 'b256.js': 'big', 'old.js': 'old', 'contig.js': 'contig' },
    );
  });

  it('treats a type-0 entry with a trailing slash as a directory with no body', async () => {
    await check(
      [
        { name: 'package/dir/', size: 600 },
        { name: 'package/dir/f.js', body: 'f' },
      ],
      { 'dir/f.js': 'f' },
    );
  });

  it('ignores devices, fifos, directories and unknown types but skips their bodies', async () => {
    await check(
      [
        { name: 'package/dev', type: '3' },
        { name: 'package/fifo', type: '6' },
        { name: 'package/d', type: '5' },
        { name: 'package/weird', type: 'Z', body: 'skipped body' },
        { name: 'package/sparse', type: 'S', body: 'sparse' },
        { name: 'package/kept.js', body: 'kept' },
      ],
      { 'kept.js': 'kept' },
    );
  });

  it('lets the last entry win when a path repeats', async () => {
    const tar = rawTar([
      { name: 'package/dup.js', body: 'first' },
      { name: 'package/./dup.js', body: 'second' },
      { name: 'package/dup.js', type: '2', linkname: '/etc/passwd' },
    ]);
    expect(indexTarball(tar).files.get('dup.js')).toEqual(fp('second'));
    expect(extractFile(tar, 'dup.js')?.toString()).toBe('second');
    await expectAgreesWithNodeTar(tar);
  });

  it('stops at two zero blocks and ignores what follows', async () => {
    const tar = Buffer.concat([rawTar([{ name: 'package/a.js', body: 'a' }]), Buffer.from('trailing garbage')]);
    expect(indexTarball(tar).files).toEqual(new Map([['a.js', fp('a')]]));
  });

  it('continues after a single zero block', async () => {
    const tar = Buffer.concat([
      rawTar([{ name: 'package/a.js', body: 'a' }], { end: false }),
      Buffer.alloc(512),
      rawTar([{ name: 'package/b.js', body: 'b' }]),
    ]);
    expect([...indexTarball(tar).files.keys()]).toEqual(['a.js', 'b.js']);
    await expectAgreesWithNodeTar(tar);
  });
});

describe('indexTarball safety', () => {
  it('skips and records links, never indexing them', () => {
    const tar = rawTar([
      { name: 'package/sym', type: '2', linkname: '../../outside' },
      { name: 'package/hard', type: '1', linkname: 'package/index.js' },
      { name: 'package/index.js', body: 'x' },
    ]);
    const index = indexTarball(tar);
    expect([...index.files.keys()]).toEqual(['index.js']);
    expect(index.skipped).toEqual([
      { path: 'package/sym', reason: 'link' },
      { path: 'package/hard', reason: 'link' },
    ]);
  });

  it('skips and records unsafe and empty paths', () => {
    const tar = rawTar([
      { name: 'package/../evil.js', body: 'e' },
      { name: 'package/a/../../evil.js', body: 'e' },
      { name: 'package/C:../evil.js', body: 'e' },
      { name: '/etc/passwd', body: 'p' },
      { name: 'package', body: 'top-level file' },
      { name: 'package/ok.js', body: 'ok' },
    ]);
    const index = indexTarball(tar);
    // npm strips "" (the first component) from "/etc/passwd": it lands inside the package.
    expect([...index.files.keys()]).toEqual(['etc/passwd', 'ok.js']);
    expect(index.skipped).toEqual([
      { path: 'package/../evil.js', reason: 'unsafe-path' },
      { path: 'package/a/../../evil.js', reason: 'unsafe-path' },
      { path: 'package/C:../evil.js', reason: 'unsafe-path' },
      { path: 'package', reason: 'empty-path' },
    ]);
  });

  it('throws TarballError on a header checksum failure', () => {
    const tar = rawTar([{ name: 'package/a.js', body: 'a', badChecksum: true }]);
    expect(() => indexTarball(tar)).toThrow(TarballError);
  });

  it('throws TarballError on bad gzip and on truncated bodies', () => {
    expect(() => indexTarball(Buffer.from([0x1f, 0x8b, 1, 2, 3]))).toThrow(TarballError);
    const tar = rawTar([{ name: 'package/a.js', body: 'x'.repeat(2000) }], { end: false });
    expect(() => indexTarball(tar.subarray(0, 1024))).toThrow(TarballError);
  });

  it('throws when node-tar would read a dropped header body as headers', () => {
    expect(() => indexTarball(rawTar([{ name: 'package/a.js', linkname: 'x', body: 'body' }]))).toThrow(TarballError);
    expect(() => indexTarball(rawTar([{ name: '', body: 'body' }]))).toThrow(TarballError);
    // Without a body, dropping the header is harmless: same result as npm.
    expect([...indexTarball(rawTar([{ name: 'package/a.js', linkname: 'x' }, { name: 'package/b.js', body: 'b' }])).files.keys()]).toEqual(['b.js']);
  });

  it('indexes an empty archive as empty', () => {
    expect(indexTarball(Buffer.alloc(1024)).files.size).toBe(0);
    expect(indexTarball(Buffer.alloc(0)).files.size).toBe(0);
  });
});

describe('normalizeEntryPath', () => {
  it('strips the first component and normalises', () => {
    expect(normalizeEntryPath('package/a/b.js')).toBe('a/b.js');
    expect(normalizeEntryPath('node/index.d.ts')).toBe('index.d.ts');
    expect(normalizeEntryPath('package//a/./b.js')).toBe('a/b.js');
    expect(normalizeEntryPath('./package/a.js')).toBe('package/a.js');
    // npm strips before checking for "..", so a leading ".." component is just stripped.
    expect(normalizeEntryPath('../a.js')).toBe('a.js');
  });

  it('strips absolute roots and drive letters after the first component, as node-tar does (DG-SEC-13)', () => {
    expect(normalizeEntryPath('/abs/x')).toBe('abs/x');
    expect(normalizeEntryPath('/package/abs2.js')).toBe('package/abs2.js');
    expect(normalizeEntryPath('C:/x/y')).toBe('x/y');
    expect(normalizeEntryPath('package/C:drive.js')).toBe('drive.js');
    expect(normalizeEntryPath('package/C:\\win.js')).toBe('win.js');
    expect(normalizeEntryPath('package//etc/x')).toBe('etc/x');
    expect(normalizeEntryPath('package/\\\\server\\share\\y.js')).toBe('y.js');
    expect(normalizeEntryPath('package///?/C:/r.js')).toBe('r.js');
    expect(normalizeEntryPath('package/c:/d:/e.js')).toBe('e.js');
    expect(normalizeEntryPath('package/a\\b.js')).toBe('a\\b.js');
  });

  it('returns null for unsafe or empty paths', () => {
    const tooDeep = `package/${'d/'.repeat(1024)}f.js`;
    for (const raw of ['', 'package', 'package/', 'package/./', '/', 'C:', 'package/C:', 'package/../x', 'package/a/..', 'package/a\0b', 'package/..\\..\\x', 'package/C:../x', tooDeep]) {
      expect(normalizeEntryPath(raw), JSON.stringify(raw.slice(0, 40))).toBeNull();
    }
    expect(normalizeEntryPath(`package/${'d/'.repeat(1023)}f.js`)).not.toBeNull();
  });

  it('stays linear on long runs of roots', () => {
    const started = performance.now();
    expect(normalizeEntryPath(`package/${'\\'.repeat(1 << 20)}x`)).toBe('x');
    expect(normalizeEntryPath(`package/${'C:\\'.repeat(1 << 18)}x`)).toBe('x');
    expect(normalizeEntryPath(`package/${'/'.repeat(1000)}x`)).toBe('x');
    expect(normalizeEntryPath(`package/${'\\\\s\\h\\'.repeat(1 << 17)}x`)).toBe('x');
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('npmExtract option (pacote install semantics)', () => {
  it('installs .gitignore as .npmignore', () => {
    const tar = rawTar([{ name: 'package/.gitignore', body: 'git' }]);
    expect([...indexTarball(tar).files.keys()]).toEqual(['.gitignore']);
    expect(indexTarball(tar, { npmExtract: true }).files).toEqual(new Map([['.npmignore', fp('git')]]));
    expect(extractFile(tar, '.npmignore', { npmExtract: true })?.toString()).toBe('git');
    expect(extractFile(tar, '.gitignore', { npmExtract: true })).toBeUndefined();
  });

  it('drops .gitignore when a .npmignore came first, and lets a later .npmignore win', () => {
    const before = rawTar([
      { name: 'package/sub/.npmignore', body: 'npm' },
      { name: 'package/sub/.gitignore', body: 'git' },
    ]);
    expect(indexTarball(before, { npmExtract: true }).files).toEqual(new Map([['sub/.npmignore', fp('npm')]]));
    const after = rawTar([
      { name: 'package/.gitignore', body: 'git' },
      { name: 'package/.npmignore', body: 'npm' },
    ]);
    expect(indexTarball(after, { npmExtract: true }).files).toEqual(new Map([['.npmignore', fp('npm')]]));
  });
});

describe('extractFile', () => {
  it('returns a copy of the bytes, or undefined when absent', async () => {
    const tgz = await buildTgz({ 'a.js': 'alpha', 'b/c.bin': Buffer.from([9, 8, 7]) });
    expect(extractFile(tgz, 'a.js')?.toString()).toBe('alpha');
    expect(extractFile(tgz, 'b/c.bin')).toEqual(Buffer.from([9, 8, 7]));
    expect(extractFile(tgz, 'missing.js')).toBeUndefined();
    expect(extractFile(tgz, 'package/a.js')).toBeUndefined();
  });
});

/**
 * What `npm install` really writes: node-tar's Unpack with pacote's options
 * (strip: 1, links filtered out), into a temp dir, then fingerprinted.
 */
async function npmExtractedFiles(tgz: Buffer): Promise<Map<string, FileFingerprint>> {
  const dir = await makeTempDir('depguard-untar-');
  try {
    await new Promise<void>((resolve, reject) => {
      const unpack = untar({ cwd: dir, strip: 1, filter: (_p, entry) => !/Link$/.test((entry as { type: string }).type), onwarn: () => {} });
      unpack.on('close', () => resolve());
      unpack.on('error', reject);
      unpack.end(tgz);
    });
    const files = new Map<string, FileFingerprint>();
    const walk = async (rel: string): Promise<void> => {
      for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
        const child = rel ? `${rel}/${entry.name}` : entry.name;
        const stat = await lstat(path.join(dir, child));
        if (stat.isDirectory()) await walk(child);
        else if (stat.isFile()) {
          const data = await readFile(path.join(dir, child));
          files.set(child, { sha512: sha512Hex(data), size: data.length });
        }
      }
    };
    await walk('');
    return files;
  } finally {
    await removeDir(dir);
  }
}

describe('absolute and drive-letter entries: the files npm really installs (DG-SEC-13)', () => {
  it('agrees with node-tar Unpack (strip: 1) entry for entry', async () => {
    const tar = rawTar([
      { name: 'package/package.json', body: '{"name":"abs-entries","version":"1.0.0"}' },
      { name: 'package/x.js', body: 'what a naive reader thinks is installed' },
      { name: '/x.js', body: 'what npm installed over it' },
      { name: '/abs.js', body: 'abs' },
      { name: '/package/abs2.js', body: 'abs2' },
      { name: 'package/C:drive.js', body: 'drive' },
      { name: 'package/C:\\win.js', body: 'win' },
      { name: 'C:/pkg/c.js', body: 'first component is a drive' },
      { name: 'package//etc/y.js', body: 'double slash' },
      { name: 'package/\\\\server\\share\\unc.js', body: 'unc' },
      { name: 'package///?/C:/dev.js', body: 'device path' },
      { name: 'package/a\\b.js', body: 'a backslash is a file name character on POSIX' },
      { name: 'package/C:../evil.js', body: 'never extracted' },
      { name: 'package/a\\..\\evil2.js', body: 'never extracted' },
      { name: '../evil3.js', body: 'the first component is stripped whatever it is' },
      { name: '../../evil4.js', body: 'never extracted' },
    ]);
    const ours = indexTarball(tar);
    expect(ours.files).toEqual(await npmExtractedFiles(tar));
    expect(ours.files.get('x.js')).toEqual(fp('what npm installed over it'));
    expect(ours.files.has('evil3.js')).toBe(true);
    expect(ours.skipped.map((s) => s.path)).toEqual(['package/C:../evil.js', 'package/a\\..\\evil2.js', '../../evil4.js']);
  });

  it('agrees with node-tar Unpack on every well-formed archive too', async () => {
    const tgz = await buildTgz({ 'package.json': '{}', 'lib/a.js': 'a', [`deep/${'n'.repeat(120)}.js`]: 'pax' });
    expect(indexTarball(tgz).files).toEqual(await npmExtractedFiles(tgz));
  });
});

describe('inflation: once, and within hard caps (DG-SEC-07)', () => {
  const zeros = (bytes: number) => rawTar([{ name: 'package/package.json', body: '{}' }, { name: 'package/zeros.bin', body: Buffer.alloc(bytes) }]);

  it('never inflates twice: gzip(gzip(tar)) is not a tar archive npm can extract', () => {
    const nested = gzipSync(gzipSync(zeros(1024)));
    expect(() => indexTarball(nested)).toThrow(/itself gzip data/);
    const once = inflateTarballSync(nested);
    expect(() => indexTarball(once)).toThrow(TarballError);
    expect(() => extractFile(once, 'zeros.bin')).toThrow(TarballError);
  });

  it('reads an InflatedTar as is and agrees with reading the raw bytes', async () => {
    const tgz = gzipSync(zeros(5000));
    const inflated = await inflateTarball(tgz);
    expect(inflateTarballSync(tgz).bytes).toEqual(inflated.bytes);
    expect(inflated).toBeInstanceOf(InflatedTar);
    expect(inflated.bytes).toEqual(gunzipTarball(tgz));
    expect(indexTarball(inflated).files).toEqual(indexTarball(tgz).files);
    expect(extractFile(inflated, 'zeros.bin')).toEqual(Buffer.alloc(5000));
  });

  it('inflates an honest archive into one buffer of exactly the size its trailer declares', () => {
    const tar = zeros(3 * 1024 * 1024);
    const out = gunzipTarball(gzipSync(tar));
    expect(out).toEqual(tar);
    expect(out.buffer.byteLength).toBeLessThanOrEqual(tar.length + 1);
    expect(gunzipTarball(gzipSync(tar), { inflatedSize: tar.length })).toEqual(tar);
  });

  it('refuses a bomb from its gzip trailer before inflating it', () => {
    const bomb = gzipSync(zeros(64 * 1024 * 1024), { level: 9 });
    expect(bomb.length).toBeLessThan(200 * 1024);
    expect(() => gunzipTarball(bomb, { maxInflatedBytes: 16 * 1024 * 1024 })).toThrow(/declares \d+ inflated bytes.*16777216-byte \(16 MiB\) inflated-size limit/);
    expect(() => indexTarball(bomb, { maxInflatedBytes: 16 * 1024 * 1024 })).toThrow(TarballError);
  });

  it('caps streams whose trailer understates them (several gzip members), and still reads them as npm does', async () => {
    const tar = zeros(4 * 1024 * 1024);
    const head = tar.subarray(0, tar.length - 1024);
    const multi = Buffer.concat([gzipSync(head), gzipSync(tar.subarray(head.length))]);
    expect(multi.readUInt32LE(multi.length - 4)).toBe(1024);
    expect(gunzipTarball(multi)).toEqual(tar);
    expect(indexTarball(multi).files).toEqual(indexTarball(tar).files);
    expect(() => gunzipTarball(multi, { maxInflatedBytes: 1024 * 1024 })).toThrow(/inflates to more than 1048576 bytes/);
    // The async reader counts first, then inflates into one exact-size buffer.
    const counted = await inflateTarball(multi);
    expect(counted.bytes).toEqual(tar);
    expect(counted.bytes.buffer.byteLength).toBeLessThanOrEqual(tar.length + 1);
    await expect(inflateTarball(multi, { maxInflatedBytes: 1024 * 1024 })).rejects.toThrow(/inflates to more than 1048576 bytes/);
    await expect(inflateTarball(Buffer.concat([multi.subarray(0, 100), Buffer.alloc(30)]))).rejects.toThrow(TarballError);
  });

  it('caps uncompressed input and single entries', () => {
    const tar = zeros(4096);
    expect(() => indexTarball(tar, { maxInflatedBytes: 1024 })).toThrow(/uncompressed tar/);
    expect(() => indexTarball(tar, { maxEntryBytes: 4095 })).toThrow(/declares 4096 bytes, above the 4095-byte .* per-entry limit/);
    expect(indexTarball(tar, { maxEntryBytes: 4096 }).files.get('zeros.bin')?.size).toBe(4096);
  });
});

describe('differential: every cached tarball of this project vs node-tar', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
    packages: Record<string, { integrity?: string }>;
  };
  const npmCache = defaultCacheDir();
  const cached = Object.entries(lock.packages)
    .filter(([key]) => key !== '')
    .map(([key, entry]) => {
      const hash = entry.integrity ? parseSri(entry.integrity)[0] : undefined;
      const file = hash ? cachePathFor(npmCache, hash) : undefined;
      return { key, file: file && existsSync(file) ? file : undefined };
    })
    .filter((x): x is { key: string; file: string } => x.file !== undefined);

  it('finds cached tarballs to compare', () => {
    if (process.env.DEPGUARD_REQUIRE_WARM_CACHE === '1') expect(cached.length).toBeGreaterThan(50);
  });

  it('lists exactly the regular files node-tar sees, with the same sha512', async () => {
    let files = 0;
    for (const { key, file } of cached) {
      const tgz = readFileSync(file);
      const ours = indexTarball(tgz);
      const reference = await nodeTarIndex(tgz);
      expect(ours.files, key).toEqual(reference.files);
      expect(ours.skipped.filter((s) => s.reason === 'link').length, key).toBe(reference.links.length);
      files += ours.files.size;
    }
    expect(files === 0 || files > cached.length).toBe(true);
  });
});

describe('a gzip trailer that lies about its size (review round 3)', () => {
  it('is refused as bad gzip without sizing a buffer by the claim', async () => {
    const tar = await buildTgz({ 'package/index.js': 'x' });
    const lying = Buffer.from(tar);
    lying.writeUInt32LE(0x3ffffff0, lying.length - 4);
    const alloc = vi.spyOn(Buffer, 'allocUnsafe');
    try {
      expect(() => gunzipTarball(lying)).toThrow(TarballError);
      await expect(inflateTarball(lying)).rejects.toThrow(TarballError);
      expect(alloc.mock.calls.every(([size]) => size < 64 * 1024 ** 2)).toBe(true);
    } finally {
      alloc.mockRestore();
    }
  });
});
