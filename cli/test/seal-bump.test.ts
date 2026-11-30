import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sealExaminer, sealPackage, snapshotOf, SEAL_FORMAT } from '../src/consult/seal.js';
import type { SealFile } from '../src/consult/seal.js';
import type { ExamContext, InstalledBody, LedgerEntry, ReanimationReason } from '../src/types.js';
import { makeTempDir, removeDir } from './helpers/tarballs.js';

/**
 * The seal's rule for a body whose version changed since the seal: changed files are SEAL_BROKEN
 * only when no published body exists at all; a body that only could not be fetched is SEAL_STALE.
 */

let dir: string;
beforeEach(async () => {
  dir = await makeTempDir('depguard-seal-bump-');
});
afterEach(async () => {
  await removeDir(dir);
});

function body(text: string): InstalledBody {
  const pkg = path.join(dir, String(Math.random()).slice(2));
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(pkg, 'index.js'), text);
  const sha512 = createHash('sha512').update(text).digest('hex');
  return { dir: pkg, files: new Map([['index.js', { sha512, size: Buffer.byteLength(text) }]]), symlinks: [], special: [], read: () => Buffer.from(text) };
}

function sealOf(id: string, verdict: 'ALIVE' | 'UNKNOWN'): SealFile {
  const sealed = sealPackage('x', '1.0.0', verdict, snapshotOf(body('original\n')));
  return { format: SEAL_FORMAT, tool: 'test', sealedAt: '2026-11-01T00:00:00.000Z', lockfile: 'package-lock.json', lockfileIntegrity: 'sha512-x', packages: { [id]: sealed }, digest: 'sha512-x' };
}

async function rule(opts: { id?: string; ledger?: Partial<LedgerEntry> | null; reason?: ReanimationReason; sealedAs?: 'ALIVE' | 'UNKNOWN'; bundler?: Partial<LedgerEntry>; noPatientAt?: boolean; registry?: string }): Promise<[string, string][]> {
  const id = opts.id ?? 'node_modules/x';
  const ledger = opts.ledger === null ? {} : { ledger: { path: id, name: 'x', version: '1.0.1', resolved: 'https://registry.npmjs.org/x/-/x-1.0.1.tgz', ...opts.ledger } };
  const bundlerId = id.slice(0, id.lastIndexOf('/node_modules/'));
  const ctx = {
    patient: { id, name: 'x', version: '1.0.1', installed: body('stitched\n'), ...ledger },
    ...(opts.noPatientAt ? {} : { patientAt: (at: string) => (opts.bundler && at === bundlerId ? { id: at, name: 'g', version: '1.0.0', ledger: { path: at, name: 'g', version: '1.0.0', ...opts.bundler } } : undefined) }),
    registry: opts.registry === undefined ? null : { registryUrl: opts.registry },
    root: dir,
    bodyOf: async () => undefined,
    resolveDependency: () => undefined,
    patches: [],
    ...(opts.reason ? { reanimationError: { reason: opts.reason, message: 'm' } } : {}),
  } as unknown as ExamContext;
  const report = await sealExaminer(sealOf(id, opts.sealedAs ?? 'ALIVE')).examine(ctx);
  return report.findings.map((f) => [f.code, f.severity]);
}

describe('the seal after a version bump', () => {
  it('condemns changed files when the lockfile says no published body exists (git, file:, a link)', async () => {
    expect(await rule({ ledger: { resolved: 'file:vendor/x-1.0.1.tgz' }, reason: 'NOT_REGISTRY_SOURCE' })).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(await rule({ ledger: { resolved: 'git+ssh://git@github.com/o/x.git#abc' }, reason: 'NOT_REGISTRY_SOURCE' })).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(await rule({ ledger: { link: true, resolved: 'packages/x' } })).toEqual([['SEAL_BROKEN', 'critical']]);
  });

  it('condemns a stray the registry has no such version of: no lockfile names another source', async () => {
    expect(await rule({ ledger: null, reason: 'NOT_FOUND' })).toEqual([['SEAL_BROKEN', 'critical']]);
  });

  it('condemns a version the registry it names has never published', async () => {
    expect(await rule({ reason: 'NOT_FOUND', registry: 'https://registry.npmjs.org' })).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(await rule({ ledger: { resolved: undefined }, reason: 'NOT_FOUND', registry: 'https://registry.npmjs.org' })).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(await rule({ ledger: { resolved: 'https://npm.corp.example/x/-/x-1.0.1.tgz' }, reason: 'NOT_FOUND', registry: 'https://npm.corp.example/' })).toEqual([['SEAL_BROKEN', 'critical']]);
  });

  it('keeps it stale when the published body only could not be fetched (offline, a network failure, a registry depguard did not ask)', async () => {
    expect(await rule({ reason: 'OFFLINE_CACHE_MISS' })).toEqual([['SEAL_STALE', 'warn']]);
    expect(await rule({ reason: 'FETCH_FAILED' })).toEqual([['SEAL_STALE', 'warn']]);
    expect(await rule({ ledger: { resolved: 'https://npm.corp.example/x/-/x-1.0.1.tgz' }, reason: 'NOT_FOUND', registry: 'https://registry.npmjs.org' })).toEqual([['SEAL_STALE', 'warn']]);
  });

  it('judges a bundled body by the package whose tarball carries it, whatever the seal recorded', async () => {
    const id = 'node_modules/g/node_modules/x';
    const bundled = { inBundle: true, resolved: undefined };
    expect(await rule({ id, ledger: bundled, bundler: { resolved: 'file:vendor/g.tgz' }, sealedAs: 'ALIVE' })).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(await rule({ id, ledger: bundled, bundler: { resolved: 'https://registry.npmjs.org/g/-/g-1.0.0.tgz' }, sealedAs: 'UNKNOWN' })).toEqual([['SEAL_STALE', 'warn']]);
    expect(await rule({ id: 'packages/app/node_modules/x', ledger: bundled })).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(await rule({ id, ledger: bundled })).toEqual([['SEAL_BROKEN', 'critical']]); // no package carries it
    expect(await rule({ id, ledger: bundled, noPatientAt: true })).toEqual([['SEAL_STALE', 'warn']]);
  });
});
