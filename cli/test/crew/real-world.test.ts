import { createHash } from 'node:crypto';
import { Parser } from 'tar';
import type { ReadEntry } from 'tar';
import { describe, expect, it } from 'vitest';
import { CREW } from '../../src/crew/index.js';
import type { OrganReport } from '../../src/types.js';
import { patientVerdict } from '../../src/verdict.js';
import { OFFLINE_TESTS, liveRegistry, makeBody, makeContext, makeInstalled, makeLedgerEntry } from '../helpers/bodies.js';
import type { Tree } from '../helpers/bodies.js';

/**
 * The money shot on real published bytes: is-odd@3.0.1's tarball from the
 * registry is the true body (unpacked here with node-tar, a test-only
 * dependency), and one line is stitched into the installed copy.
 * Skipped with DEPGUARD_OFFLINE_TESTS=1.
 */

const INTEGRITY = 'sha512-CQpnWPrDwmP1+SMHXZhtLtJv90yiyVfluGsX5iNCVkrhQtU3TQHsUWPG9wkdk9Lgd5yNpAg9jQEo90CBaXgWMA==';

async function unpack(tgz: Buffer): Promise<Tree> {
  const tree: Tree = {};
  await new Promise<void>((resolve, reject) => {
    const parser = new Parser({
      onReadEntry: (entry: ReadEntry) => {
        const chunks: Buffer[] = [];
        entry.on('data', (c: Buffer) => chunks.push(c));
        entry.on('end', () => {
          if (entry.type === 'File') tree[entry.path.split('/').slice(1).join('/')] = Buffer.concat(chunks);
        });
      },
    });
    parser.on('end', resolve);
    parser.on('error', reject);
    parser.end(tgz);
  });
  return tree;
}

async function autopsy(installedTree: Tree, published: Tree): Promise<{ verdict: string; reports: OrganReport[] }> {
  const body = makeBody(published, { name: 'is-odd', version: '3.0.1', integrity: INTEGRITY, source: 'registry' });
  const ctx = makeContext({
    patient: { id: 'node_modules/is-odd', name: 'is-odd', version: '3.0.1', ledger: makeLedgerEntry({ name: 'is-odd', version: '3.0.1', integrity: INTEGRITY }), installed: makeInstalled(installedTree) },
    body,
    registry: liveRegistry(),
  });
  const reports: OrganReport[] = [];
  for (const organ of CREW) reports.push(await organ.examine(ctx));
  return { verdict: patientVerdict(reports), reports };
}

describe.skipIf(OFFLINE_TESTS)('the autopsy on real published bytes', () => {
  let published: Tree | undefined;
  const truebody = async (): Promise<Tree> => {
    if (!published) {
      const tgz = await liveRegistry().tarball('https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz');
      expect(`sha512-${createHash('sha512').update(tgz).digest('base64')}`).toBe(INTEGRITY);
      published = await unpack(tgz);
    }
    return published;
  };

  it('an untouched is-odd@3.0.1 is ALIVE', async () => {
    const tree = await truebody();
    const { verdict, reports } = await autopsy({ ...tree }, tree);
    expect(verdict).toBe('ALIVE');
    expect(reports.map((r) => `${r.organ}: ${r.summary}`)).toEqual([
      'byte-diff: all 4 files match the true body',
      'script-sniffer: no install scripts stitched in',
      'provenance: registry signature verified',
      'graph-drift: matches the ledger',
    ]);
  });

  it('one stitched line makes it a MONSTER, named and quoted', async () => {
    const tree = await truebody();
    const index = tree['index.js'] as Buffer;
    const { verdict, reports } = await autopsy({ ...tree, 'index.js': Buffer.concat([index, Buffer.from('// MALICIOUS: steal env\n')]) }, tree);
    expect(verdict).toBe('MONSTER');
    const [byteDiff] = reports;
    expect(byteDiff?.summary).toBe('index.js altered after publication (+1 −0)');
    expect(byteDiff?.findings).toEqual([
      { organ: 'byte-diff', severity: 'critical', code: 'FILE_MODIFIED', message: 'index.js altered after publication (+1 −0)', file: 'index.js', detail: '+ // MALICIOUS: steal env' },
    ]);
  });
});
