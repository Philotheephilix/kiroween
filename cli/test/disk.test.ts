import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFromCache, defaultCacheDir } from '../src/cache.js';
import { listInstalledPackages, readInstalled } from '../src/disk.js';
import { readLedger } from '../src/lockfile.js';
import { indexTarball } from '../src/tarball.js';
import { fingerprintsOf, makeTempDir, removeDir, sha512Hex, writeTree } from './helpers/tarballs.js';

let tmp: string;
beforeEach(async () => {
  tmp = await makeTempDir();
});
afterEach(async () => {
  await removeDir(tmp);
});

describe('readInstalled', () => {
  const own = {
    'package.json': '{"name":"pkg","version":"1.0.0","scripts":{"test":"x"}}',
    'index.js': 'module.exports = 42;\n',
    'lib/a.js': 'a',
    '.npmignore': 'dot files count',
    'docs/node_modules/fixture.js': 'only the top-level node_modules is excluded',
  };

  it('fingerprints regular files, excluding the package\'s own node_modules', async () => {
    const pkg = path.join(tmp, 'pkg');
    await writeTree(pkg, { ...own, 'node_modules/dep/package.json': '{}', 'node_modules/dep/index.js': 'nested' });
    const body = await readInstalled(pkg);
    expect(body?.dir).toBe(pkg);
    expect(body?.files).toEqual(fingerprintsOf(own));
    expect(body?.symlinks).toEqual([]);
    expect(body?.manifest).toMatchObject({ name: 'pkg', version: '1.0.0', scripts: { test: 'x' } });
  });

  it('records symbolic links without following them', async () => {
    const pkg = path.join(tmp, 'pkg');
    await writeTree(pkg, own);
    await writeTree(path.join(tmp, 'outside'), { 'secret.js': 'outside the package' });
    await symlink(path.join(tmp, 'outside'), path.join(pkg, 'linked-dir'));
    await symlink(path.join(tmp, 'outside', 'secret.js'), path.join(pkg, 'lib', 'linked.js'));
    await symlink('/nonexistent/target', path.join(pkg, 'dangling'));
    await symlink(path.join(tmp, 'outside'), path.join(pkg, 'node_modules'));
    const body = await readInstalled(pkg);
    expect(body?.symlinks).toEqual(['dangling', 'lib/linked.js', 'linked-dir', 'node_modules']);
    expect([...(body?.files.keys() ?? [])].some((f) => f.includes('secret'))).toBe(false);
    expect(body?.read('lib/linked.js')).toBeUndefined();
    expect(body?.read('linked-dir/secret.js')).toBeUndefined();
    expect(body?.read('node_modules/secret.js')).toBeUndefined();
  });

  it('reads current bytes for any package-relative path, including bundled node_modules', async () => {
    const pkg = path.join(tmp, 'pkg');
    await writeTree(pkg, { ...own, 'node_modules/bundled/lib/x.js': 'bundled bytes' });
    const body = await readInstalled(pkg);
    expect(body?.read('index.js')?.toString()).toBe('module.exports = 42;\n');
    expect(body?.read('node_modules/bundled/lib/x.js')?.toString()).toBe('bundled bytes');
    await writeFile(path.join(pkg, 'index.js'), 'changed');
    expect(body?.read('index.js')?.toString()).toBe('changed');
  });

  it('refuses paths that escape the package, directories and missing files', async () => {
    const pkg = path.join(tmp, 'pkg');
    await writeTree(pkg, own);
    await writeFile(path.join(tmp, 'escape.js'), 'outside');
    const body = await readInstalled(pkg);
    for (const bad of ['../escape.js', 'lib/../../escape.js', path.join(tmp, 'escape.js'), '/etc/passwd', '', 'lib', 'lib/', './index.js', 'missing.js', 'lib//a.js', 'a\0b']) {
      expect(body?.read(bad), bad).toBeUndefined();
    }
  });

  it('ignores FIFOs and other special files', async () => {
    const pkg = path.join(tmp, 'pkg');
    await writeTree(pkg, own);
    try {
      execFileSync('mkfifo', [path.join(pkg, 'pipe')]);
    } catch {
      return; // no mkfifo on this platform
    }
    const body = await readInstalled(pkg);
    expect(body?.files.has('pipe')).toBe(false);
    expect(body?.read('pipe')).toBeUndefined();
  });

  it('hashes large files in chunks with the same result', async () => {
    const pkg = path.join(tmp, 'pkg');
    const big = Buffer.alloc(17 * 1024 * 1024 + 123, 7);
    await writeTree(pkg, { 'package.json': '{}', 'big.bin': big });
    const body = await readInstalled(pkg);
    expect(body?.files.get('big.bin')).toEqual({ sha512: sha512Hex(big), size: big.length });
  });

  it('leaves manifest undefined when package.json is missing or invalid, and strips a BOM', async () => {
    await writeTree(path.join(tmp, 'none'), { 'index.js': '' });
    expect((await readInstalled(path.join(tmp, 'none')))?.manifest).toBeUndefined();
    await writeTree(path.join(tmp, 'bad'), { 'package.json': '{oops' });
    expect((await readInstalled(path.join(tmp, 'bad')))?.manifest).toBeUndefined();
    await writeTree(path.join(tmp, 'array'), { 'package.json': '[]' });
    expect((await readInstalled(path.join(tmp, 'array')))?.manifest).toBeUndefined();
    await writeTree(path.join(tmp, 'bom'), { 'package.json': '﻿{"name":"bom"}' });
    expect((await readInstalled(path.join(tmp, 'bom')))?.manifest?.name).toBe('bom');
  });

  it('returns undefined for an absent path, a file, or a symlinked directory', async () => {
    await writeTree(tmp, { 'file.txt': 'x', 'real/package.json': '{}' });
    await symlink(path.join(tmp, 'real'), path.join(tmp, 'link'));
    expect(await readInstalled(path.join(tmp, 'absent'))).toBeUndefined();
    expect(await readInstalled(path.join(tmp, 'file.txt'))).toBeUndefined();
    expect(await readInstalled(path.join(tmp, 'link'))).toBeUndefined();
  });

  it('is deterministic', async () => {
    const pkg = path.join(tmp, 'pkg');
    await writeTree(pkg, own);
    const first = await readInstalled(pkg);
    const second = await readInstalled(pkg);
    expect([...(first?.files ?? [])]).toEqual([...(second?.files ?? [])]);
  });
});

describe('listInstalledPackages', () => {
  it('lists scoped and nested packages, sorted, skipping dot-entries, links and non-packages', async () => {
    await writeTree(tmp, {
      'node_modules/a/package.json': '{}',
      'node_modules/a/node_modules/b/package.json': '{}',
      'node_modules/a/node_modules/@s/c/package.json': '{}',
      'node_modules/a/node_modules/@s/c/node_modules/d/package.json': '{}',
      'node_modules/@scope/pkg/package.json': '{}',
      'node_modules/z/package.json': '{}',
      'node_modules/not-a-package/index.js': '',
      'node_modules/not-a-package/node_modules/hidden/package.json': '{}',
      'node_modules/.bin/a': '',
      'node_modules/.cache/x/package.json': '{}',
      'node_modules/.package-lock.json': '{}',
      'node_modules/a/node_modules/.bin/x': '',
      'packages/ws/package.json': '{}',
    });
    await symlink(path.join(tmp, 'packages', 'ws'), path.join(tmp, 'node_modules', 'ws'));
    await mkdir(path.join(tmp, 'node_modules', '@empty'));
    expect(listInstalledPackages(tmp)).toEqual([
      'node_modules/@scope/pkg',
      'node_modules/a',
      'node_modules/a/node_modules/@s/c',
      'node_modules/a/node_modules/@s/c/node_modules/d',
      'node_modules/a/node_modules/b',
      'node_modules/z',
    ]);
  });

  it('counts a directory whose package.json is a symlink as a package (so it gets examined)', async () => {
    await writeTree(tmp, { 'node_modules/p/index.js': '', 'elsewhere.json': '{}' });
    await symlink(path.join(tmp, 'elsewhere.json'), path.join(tmp, 'node_modules', 'p', 'package.json'));
    expect(listInstalledPackages(tmp)).toEqual(['node_modules/p']);
  });

  it('returns [] without node_modules', () => {
    expect(listInstalledPackages(tmp)).toEqual([]);
  });
});

describe('differential: this project\'s node_modules vs its cached tarballs', () => {
  const cliDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

  /**
   * Files an install script is known to rewrite, by package name. None of this
   * project's dependencies run one on Linux (fsevents is macOS-only), so the
   * list is empty; esbuild's bin/esbuild would belong here (its postinstall
   * replaces it with the platform binary).
   */
  const INSTALL_SCRIPT_MUTATIONS: Record<string, string[]> = {};

  it('every installed file matches the published body', async () => {
    const ledger = readLedger(cliDir);
    const cacheDir = defaultCacheDir();
    const installedIds = new Set(listInstalledPackages(cliDir));
    const differences: string[] = [];
    let compared = 0;
    for (const entry of ledger.entries) {
      if (!entry.integrity || !installedIds.has(entry.path)) continue;
      const { data } = readFromCache(cacheDir, entry.integrity);
      if (!data) continue;
      const index = indexTarball(data, { npmExtract: true });
      const installed = await readInstalled(path.join(cliDir, entry.path));
      if (!installed) {
        differences.push(`${entry.path}: listed but unreadable`);
        continue;
      }
      compared++;
      const allowed = new Set(INSTALL_SCRIPT_MUTATIONS[entry.name] ?? []);
      for (const [file, fingerprint] of index.files) {
        if (allowed.has(file)) continue;
        if (file.startsWith('node_modules/')) {
          // Bundled dependency: outside InstalledBody.files, but readable on demand.
          const bytes = installed.read(file);
          if (!bytes || sha512Hex(bytes) !== fingerprint.sha512) differences.push(`${entry.path}: bundled ${file}`);
          continue;
        }
        const actual = installed.files.get(file);
        if (!actual) differences.push(`${entry.path}: missing ${file}`);
        else if (actual.sha512 !== fingerprint.sha512 || actual.size !== fingerprint.size) differences.push(`${entry.path}: modified ${file}`);
      }
      for (const file of installed.files.keys()) {
        if (!index.files.has(file) && !allowed.has(file)) differences.push(`${entry.path}: added ${file}`);
      }
      if (installed.symlinks.length > 0) differences.push(`${entry.path}: symlinks ${installed.symlinks.join(', ')}`);
      const manifestOnDisk = JSON.parse(readFileSync(path.join(cliDir, entry.path, 'package.json'), 'utf8')) as unknown;
      expect(installed.manifest, entry.path).toEqual(manifestOnDisk);
    }
    expect(differences).toEqual([]);
    if (process.env.DEPGUARD_REQUIRE_WARM_CACHE === '1') expect(compared).toBeGreaterThan(50);
  });
});
