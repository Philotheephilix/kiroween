import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkLauncher, closest, emptyScanError, GateError, gateResult, levenshtein, locateProject, nothingVerified, onlyError } from '../src/gate.js';
import type { PatientResult, ScanResult } from '../src/types.js';
import { overallVerdict, summarize } from '../src/verdict.js';
import { makeTempDir, removeDir } from './helpers/tarballs.js';

function patient(name: string, verdict: PatientResult['verdict'], id = `node_modules/${name}`): PatientResult {
  return { id, name, version: '1.0.0', verdict, organs: [] };
}

function result(patients: PatientResult[], absent: ScanResult['absent'] = []): ScanResult {
  return {
    tool: { name: 'dependency-guard', version: '0.1.0' },
    root: '/nowhere/app',
    lockfile: '/nowhere/app/package-lock.json',
    lockfileVersion: 3,
    offline: true,
    verdict: overallVerdict(patients, false),
    summary: summarize(patients, 1),
    patients,
    absent,
  };
}

describe('locateProject', () => {
  let work: string;
  beforeEach(async () => {
    work = await makeTempDir('depguard-gate-');
  });
  afterEach(async () => {
    await removeDir(work);
  });

  it('uses the directory itself, a lockfile path, or the nearest parent with a lockfile', () => {
    writeFileSync(path.join(work, 'package-lock.json'), '{}');
    mkdirSync(path.join(work, 'a', 'b'), { recursive: true });
    expect(locateProject(work)).toEqual({ dir: work });
    expect(locateProject(path.join(work, 'package-lock.json'))).toEqual({ dir: work });
    expect(locateProject(path.join(work, 'a', 'b'))).toEqual({ dir: work, requested: path.join(work, 'a', 'b') });
  });

  it('stops at another package manager, and leaves a lockfile-less tree to the scan', () => {
    mkdirSync(path.join(work, 'pnpm', 'pkg'), { recursive: true });
    writeFileSync(path.join(work, 'pnpm', 'pnpm-lock.yaml'), '');
    expect(locateProject(path.join(work, 'pnpm', 'pkg'))).toEqual({ dir: path.join(work, 'pnpm'), requested: path.join(work, 'pnpm', 'pkg') });
    mkdirSync(path.join(work, 'bare'));
    expect(locateProject(path.join(work, 'bare'))).toEqual({ dir: path.join(work, 'bare') });
  });

  it('refuses a missing path and a file that is not a lockfile', () => {
    writeFileSync(path.join(work, 'package.json'), '{}');
    expect(() => locateProject(path.join(work, 'nope'))).toThrow(GateError);
    expect(() => locateProject(path.join(work, 'nope'))).toThrow(/does not exist$/);
    expect(() => locateProject(path.join(work, 'package.json'))).toThrow(/is a file, not a directory/);
  });
});

describe('--only and empty scans', () => {
  it('suggests the closest name within typo distance', () => {
    expect(levenshtein('is-numbr', 'is-number')).toBe(1);
    expect(levenshtein('', 'abc')).toBe(3);
    expect(closest('lodahs', ['lodash', 'chalk'])).toBe('lodash');
    expect(closest('zzzzzz', ['lodash', 'chalk'])).toBeUndefined();
  });

  it('names every unmatched name, and accepts an anomaly that impersonates one', () => {
    const r = result([patient('a', 'ALIVE'), patient('is-number.js', 'MONSTER')]);
    expect(onlyError(r, ['a', 'is-number'])).toBeUndefined();
    expect(onlyError(r, ['b'], 'only')).toBe('only b matched no installed package (did you mean a?)');
  });

  it('refuses a ledger with nothing installed, but not an empty ledger', () => {
    expect(emptyScanError(result([], [{ id: 'node_modules/x', name: 'x', version: '1.0.0', reason: 'dev' }]))).toMatch(/^node_modules is missing or empty: run npm ci first/);
    expect(emptyScanError(result([]))).toBeUndefined();
    expect(emptyScanError(result([patient('a', 'ALIVE')], [{ id: 'node_modules/x', name: 'x', version: '1.0.0', reason: 'missing' }]))).toBeUndefined();
  });
});

describe('gateResult', () => {
  it('turns a scan that verified nothing into UNKNOWN, and leaves everything else alone', () => {
    const none = result([patient('u', 'UNKNOWN')]);
    expect(nothingVerified(none.summary)).toBe(true);
    expect(gateResult(none)).toEqual({ ...none, verdict: 'UNKNOWN' });
    const partial = result([patient('u', 'UNKNOWN'), patient('a', 'ALIVE')]);
    expect(gateResult(partial)).toBe(partial);
    const monster = result([patient('u', 'UNKNOWN'), patient('m', 'MONSTER')]);
    expect(gateResult(monster).verdict).toBe('MONSTER');
    expect(gateResult(result([])).verdict).toBe('ALIVE');
  });
});

describe('checkLauncher (DG-SEC-01)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = realpathSync(await makeTempDir('dg-launcher-'));
  });
  afterEach(() => removeDir(dir));

  const node = (folder: string): string => {
    mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'node');
    writeFileSync(file, '#!/bin/sh\n');
    chmodSync(file, 0o755);
    return file;
  };

  it('refuses a scanner or node from a node_modules that is itself a link', () => {
    const cache = path.join(dir, 'cache-nm');
    const app = path.join(dir, 'app');
    mkdirSync(app);
    const self = path.join(cache, 'dependency-guard', 'dist', 'cli.js');
    mkdirSync(path.dirname(self), { recursive: true });
    writeFileSync(self, '');
    symlinkSync(cache, path.join(app, 'node_modules'));
    expect(() => checkLauncher(app, { execPath: '/usr/bin/node', self, pathEnv: '' })).toThrow(GateError);
    const bin = path.dirname(node(path.join(cache, '.bin')));
    expect(() => checkLauncher(app, { execPath: '/usr/bin/node', self: '/opt/dg/cli.js', pathEnv: bin })).toThrow(/\$PATH holds/);
  });

  it('counts a folder named ..x as inside node_modules, and a sibling as outside', () => {
    const app = path.join(dir, 'app');
    const inner = node(path.join(app, 'node_modules', '..x'));
    expect(() => checkLauncher(app, { execPath: inner, self: '/opt/dg/cli.js', pathEnv: '' })).toThrow(GateError);
    const outside = node(path.join(dir, 'tools'));
    expect(() => checkLauncher(app, { execPath: outside, self: '/opt/dg/cli.js', pathEnv: path.dirname(outside) })).not.toThrow();
  });
});
