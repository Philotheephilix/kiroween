import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertNpmInstall, findLockfile, foreignInstall, insideRoot, isSafeLockKey, LedgerError, nameFromPath, parseLedger, readLedger } from '../src/lockfile.js';
import { makeTempDir, removeDir } from './helpers/tarballs.js';

const v3 = {
  name: 'demo',
  version: '1.0.0',
  lockfileVersion: 3,
  requires: true,
  packages: {
    '': { name: 'demo', version: '1.0.0', workspaces: ['packages/*'], dependencies: { 'is-odd': '^3.0.1' } },
    'node_modules/is-odd': {
      version: '3.0.1',
      resolved: 'https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz',
      integrity: 'sha512-CQpnWPrDwmP1+SMHXZhtLtJv90yiyVfluGsX5iNCVkrhQtU3TQHsUWPG9wkdk9Lgd5yNpAg9jQEo90CBaXgWMA==',
      license: 'MIT',
      dependencies: { 'is-number': '^6.0.0' },
    },
    'node_modules/@scope/pkg': { version: '2.0.0', resolved: 'https://registry.npmjs.org/@scope/pkg/-/pkg-2.0.0.tgz', integrity: 'sha512-AAAA', dev: true },
    'node_modules/alias': { name: 'real-name', version: '1.2.3', integrity: 'sha512-BBBB', optional: true, devOptional: true },
    'node_modules/a/node_modules/@s/b': { version: '0.1.0', peer: true },
    'node_modules/bundler/node_modules/inner': { version: '1.0.0', inBundle: true },
    'node_modules/native': { version: '5.0.0', hasInstallScript: true, integrity: 'sha1-CCCC' },
    'node_modules/ws-pkg': { resolved: 'packages/ws-pkg', link: true },
    'packages/ws-pkg': { name: 'ws-pkg', version: '0.0.1' },
    'node_modules/gitdep': { version: '1.0.0', resolved: 'git+ssh://git@github.com/u/r.git#abc' },
  },
};

describe('parseLedger', () => {
  const ledger = parseLedger(v3, '/p/package-lock.json', '/p');

  it('produces one entry per package key except the root, in order', () => {
    expect(ledger.lockfileVersion).toBe(3);
    expect(ledger.lockfilePath).toBe('/p/package-lock.json');
    expect(ledger.root).toBe('/p');
    expect(ledger.entries.map((e) => e.path)).toEqual(Object.keys(v3.packages).filter((k) => k !== ''));
  });

  it('derives names from the key, or from "name" for aliases and workspace folders', () => {
    const names = Object.fromEntries(ledger.entries.map((e) => [e.path, e.name]));
    expect(names).toMatchObject({
      'node_modules/is-odd': 'is-odd',
      'node_modules/@scope/pkg': '@scope/pkg',
      'node_modules/alias': 'real-name',
      'node_modules/a/node_modules/@s/b': '@s/b',
      'node_modules/ws-pkg': 'ws-pkg',
      'packages/ws-pkg': 'ws-pkg',
    });
  });

  it('preserves integrity, resolved and every flag exactly', () => {
    const byPath = new Map(ledger.entries.map((e) => [e.path, e]));
    expect(byPath.get('node_modules/is-odd')).toEqual({
      path: 'node_modules/is-odd',
      name: 'is-odd',
      version: '3.0.1',
      resolved: v3.packages['node_modules/is-odd'].resolved,
      integrity: v3.packages['node_modules/is-odd'].integrity,
    });
    expect(byPath.get('node_modules/@scope/pkg')?.dev).toBe(true);
    expect(byPath.get('node_modules/alias')).toMatchObject({ optional: true, devOptional: true, integrity: 'sha512-BBBB' });
    expect(byPath.get('node_modules/a/node_modules/@s/b')?.peer).toBe(true);
    expect(byPath.get('node_modules/bundler/node_modules/inner')?.inBundle).toBe(true);
    expect(byPath.get('node_modules/native')).toMatchObject({ hasInstallScript: true, integrity: 'sha1-CCCC' });
    expect(byPath.get('node_modules/ws-pkg')).toEqual({ path: 'node_modules/ws-pkg', name: 'ws-pkg', version: '', resolved: 'packages/ws-pkg', link: true });
    expect(byPath.get('node_modules/gitdep')?.resolved).toBe('git+ssh://git@github.com/u/r.git#abc');
    expect(byPath.get('node_modules/is-odd')).not.toHaveProperty('dev');
  });

  it('accepts lockfile v2 (reading "packages", not "dependencies")', () => {
    const v2 = { lockfileVersion: 2, packages: { '': {}, 'node_modules/x': { version: '1.0.0' } }, dependencies: { y: { version: '9.9.9' } } };
    expect(parseLedger(v2, '/p/package-lock.json', '/p').entries.map((e) => e.name)).toEqual(['x']);
  });

  it('rejects lockfile v1, missing versions and malformed shapes with a fix hint', () => {
    const bad = [
      { lockfileVersion: 1, dependencies: {} },
      { packages: {} },
      { lockfileVersion: '3', packages: {} },
      { lockfileVersion: 3 },
      { lockfileVersion: 3, packages: { 'node_modules/x': null } },
      [],
      null,
    ];
    for (const json of bad) {
      expect(() => parseLedger(json, '/p/package-lock.json', '/p')).toThrow(LedgerError);
    }
    expect(() => parseLedger({ lockfileVersion: 1 }, '/p/package-lock.json', '/p')).toThrow(/npm install --package-lock-only/);
  });
});

describe('lockfile keys that are no path npm writes (DG-SEC-10)', () => {
  it('ignores keys with a backslash, a colon or a NUL', () => {
    for (const key of ['node_modules/..\\..\\outside\\x', 'C:/x/node_modules/a', 'node_modules/a:stream', 'node_modules/a\0b']) expect(isSafeLockKey(key), key).toBe(false);
    expect(isSafeLockKey('node_modules/@s/a/node_modules/b')).toBe(true);
    const ledger = parseLedger({ lockfileVersion: 3, packages: { 'node_modules/..\\..\\outside\\x': { version: '1.0.0' }, 'node_modules/ok': { version: '1.0.0' } } }, '/p/package-lock.json', '/p');
    expect(ledger.entries.map((e) => e.path)).toEqual(['node_modules/ok']);
  });

  it('insideRoot checks containment with path.relative', () => {
    expect(insideRoot('/p', '/p/node_modules/a')).toBe(true);
    expect(insideRoot('/p', '/p')).toBe(true);
    expect(insideRoot('/p', '/outside')).toBe(false);
    expect(insideRoot('/p', '/p/../outside')).toBe(false);
    expect(insideRoot('/p', '/p/..x')).toBe(true);
  });
});

describe('nameFromPath', () => {
  it('takes the last node_modules segment, scope-aware', () => {
    expect(nameFromPath('node_modules/a')).toBe('a');
    expect(nameFromPath('node_modules/@s/b')).toBe('@s/b');
    expect(nameFromPath('node_modules/a/node_modules/@s/b')).toBe('@s/b');
    expect(nameFromPath('node_modules/@s/b/node_modules/c')).toBe('c');
    // A scoped package may legally be called "node_modules".
    expect(nameFromPath('node_modules/@s/node_modules')).toBe('@s/node_modules');
    expect(nameFromPath('node_modules/@s/node_modules/node_modules/x')).toBe('x');
    expect(nameFromPath('packages/foo')).toBe('foo');
    expect(nameFromPath('packages/@s/foo')).toBe('@s/foo');
  });
});

describe('readLedger / findLockfile', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await makeTempDir();
  });
  afterEach(async () => {
    await removeDir(dir);
  });

  it('prefers npm-shrinkwrap.json over package-lock.json', async () => {
    await writeFile(path.join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/lock': { version: '1.0.0' } } }));
    expect(findLockfile(dir)).toBe(path.join(dir, 'package-lock.json'));
    await writeFile(path.join(dir, 'npm-shrinkwrap.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/shrink': { version: '1.0.0' } } }));
    expect(findLockfile(dir)).toBe(path.join(dir, 'npm-shrinkwrap.json'));
    const ledger = readLedger(dir);
    expect(ledger.entries.map((e) => e.name)).toEqual(['shrink']);
    expect(ledger.lockfilePath).toBe(path.join(dir, 'npm-shrinkwrap.json'));
    expect(ledger.root).toBe(dir);
  });

  it('fails with a LedgerError when the lockfile is missing or unparseable', async () => {
    expect(findLockfile(dir)).toBeUndefined();
    expect(() => readLedger(dir)).toThrow(LedgerError);
    expect(() => readLedger(dir)).toThrow(/npm install --package-lock-only/);
    await writeFile(path.join(dir, 'package-lock.json'), '{"lockfileVersion": 3, <<<<<<< HEAD');
    expect(() => readLedger(dir)).toThrow(LedgerError);
  });

  it('refuses a lockfile that is a symbolic link, without reading or quoting its target (DG-SEC-16)', async () => {
    const outside = path.join(dir, 'outside.env');
    await writeFile(outside, 'SECRET_TOKEN=npm_abcdefghijklmnop\n');
    const project = path.join(dir, 'proj');
    await mkdir(project);
    await symlink(outside, path.join(project, 'package-lock.json'));
    expect(findLockfile(project)).toBe(path.join(project, 'package-lock.json'));
    expect(() => readLedger(project)).toThrow(LedgerError);
    expect(() => readLedger(project)).toThrow('package-lock.json is a symbolic link; Dependency Guard reads only a real lockfile in the project. Replace the link with the file itself.');
  });

  it('never quotes the lockfile in a JSON parse error, only where it failed', async () => {
    await writeFile(path.join(dir, 'package-lock.json'), 'SECRET_TOKEN=npm_abcdefghijklmnop\n');
    let message = '';
    try {
      readLedger(dir);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^package-lock\.json is not valid JSON \(invalid JSON/);
    expect(message).not.toMatch(/SECRET/);
    await writeFile(path.join(dir, 'package-lock.json'), '{"lockfileVersion": 3,');
    expect(() => readLedger(dir)).toThrow('package-lock.json is not valid JSON (invalid JSON at line 1, column 23)');
    await writeFile(path.join(dir, 'package-lock.json'), '');
    expect(() => readLedger(dir)).toThrow('package-lock.json is not valid JSON (it ends early)');
  });

  it('tolerates a UTF-8 BOM like npm does', async () => {
    await writeFile(path.join(dir, 'package-lock.json'), `﻿${JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/x': { version: '1.0.0' } } })}`);
    expect(readLedger(dir).entries).toHaveLength(1);
  });

  it('names the package manager of a project without an npm lockfile', async () => {
    for (const [file, manager] of [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['.pnp.cjs', "yarn (Plug'n'Play)"]] as const) {
      const sub = path.join(dir, file.replace(/\W/g, '_'));
      await mkdir(sub);
      await writeFile(path.join(sub, file), '');
      expect(() => readLedger(sub)).toThrow(LedgerError);
      expect(() => readLedger(sub)).toThrow(`is managed by ${manager} (${file}), not npm`);
    }
  });

  it('refuses node_modules laid out by pnpm, yarn berry or bun, and accepts npm\'s', async () => {
    await mkdir(path.join(dir, 'node_modules', '.store'), { recursive: true });
    await writeFile(path.join(dir, 'node_modules', '.package-lock.json'), '{}');
    expect(foreignInstall(dir)).toBeUndefined();
    expect(() => assertNpmInstall(dir)).not.toThrow();
    for (const [mark, manager] of [['.modules.yaml', 'pnpm'], ['.yarn-state.yml', 'yarn (berry)'], ['.bun', 'bun'], ['.pnpm', 'pnpm']] as const) {
      await writeFile(path.join(dir, 'node_modules', mark), '');
      expect(foreignInstall(dir)).toEqual({ manager, evidence: `node_modules/${mark}` });
      expect(() => assertNpmInstall(dir)).toThrow(LedgerError);
      expect(() => assertNpmInstall(dir)).toThrow(`node_modules was installed by ${manager}`);
      await rm(path.join(dir, 'node_modules', mark));
    }
  });

  it('reads this project\'s real lockfile', () => {
    const cliDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    const ledger = readLedger(cliDir);
    expect(ledger.lockfileVersion).toBe(3);
    expect(ledger.entries.length).toBeGreaterThan(100);
    const diff = ledger.entries.find((e) => e.path === 'node_modules/diff');
    expect(diff?.name).toBe('diff');
    expect(diff?.integrity).toMatch(/^sha512-/);
    for (const entry of ledger.entries) expect(entry.name.length).toBeGreaterThan(0);
  });
});
