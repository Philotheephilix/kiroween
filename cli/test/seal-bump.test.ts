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

async function rule(opts: { id?: string; ledger?: Partial<LedgerEntry>; reason?: ReanimationReason; sealedAs?: 'ALIVE' | 'UNKNOWN' }): Promise<[string, string][]> {
  const id = opts.id ?? 'node_modules/x';
  const ctx = {
    patient: { id, name: 'x', version: '1.0.1', installed: body('stitched\n'), ledger: { path: id, name: 'x', version: '1.0.1', ...opts.ledger } },
    registry: null,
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
  it('condemns changed files when no published body exists (git, file:, a link, a version the registry lacks)', async () => {
    expect(await rule({ reason: 'NOT_REGISTRY_SOURCE' })).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(await rule({ reason: 'NOT_FOUND' })).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(await rule({ ledger: { link: true } })).toEqual([['SEAL_BROKEN', 'critical']]);
  });

  it('keeps it stale when the published body only could not be fetched this run', async () => {
    expect(await rule({ reason: 'OFFLINE_CACHE_MISS' })).toEqual([['SEAL_STALE', 'warn']]);
    expect(await rule({ reason: 'FETCH_FAILED' })).toEqual([['SEAL_STALE', 'warn']]);
  });

  it('judges a bundled body by its bundler: none now and none when sealed is none to be had', async () => {
    const id = 'node_modules/g/node_modules/x';
    expect(await rule({ id, ledger: { inBundle: true }, sealedAs: 'UNKNOWN' })).toEqual([['SEAL_BROKEN', 'critical']]);
    expect(await rule({ id, ledger: { inBundle: true }, sealedAs: 'ALIVE' })).toEqual([['SEAL_STALE', 'warn']]);
  });
});
