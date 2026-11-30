import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { anomalyName, declaredBins, declaresBin, isForgedLink, planCensus, storeKeyOf, workspaceFolders } from '../src/census.js';
import type { CensusEntry } from '../src/disk.js';
import type { Ledger, LedgerEntry, PackageManifest } from '../src/types.js';
import { makeTempDir, removeDir, writeTree } from './helpers/tarballs.js';

let root: string;
beforeEach(async () => {
  root = await makeTempDir('depguard-census-');
});
afterEach(async () => {
  await removeDir(root);
});

function ledgerOf(entries: Partial<LedgerEntry>[]): Ledger {
  return {
    lockfilePath: path.join(root, 'package-lock.json'),
    lockfileVersion: 3,
    root,
    entries: entries.map((e) => ({ path: e.path!, name: e.name ?? e.path!.split('/').pop()!, version: e.version ?? '1.0.0', ...e })),
  };
}

const HASH = 'AAAAAAAAAAAAAAAAAAAAAA';

/** A manifest as parsed from disk, which need not match the declared shape. */
function untyped(json: Record<string, unknown>): PackageManifest {
  return json as PackageManifest;
}

describe('storeKeyOf (npm linked strategy)', () => {
  it('parses plain and scoped store keys', () => {
    expect(storeKeyOf(`node_modules/.store/is-odd@3.0.1-${HASH}/node_modules/is-odd`)).toEqual({
      key: `is-odd@3.0.1-${HASH}`,
      name: 'is-odd',
      version: '3.0.1',
      tree: `node_modules/.store/is-odd@3.0.1-${HASH}/node_modules`,
      own: `node_modules/.store/is-odd@3.0.1-${HASH}/node_modules/is-odd`,
    });
    expect(storeKeyOf(`node_modules/.store/@s/x@1.0.0-rc.1-${HASH}/node_modules/is-number`)).toMatchObject({ name: '@s/x', version: '1.0.0-rc.1', own: `node_modules/.store/@s/x@1.0.0-rc.1-${HASH}/node_modules/@s/x` });
  });

  it('rejects anything npm does not write', () => {
    expect(storeKeyOf('node_modules/is-odd')).toBeUndefined();
    expect(storeKeyOf('node_modules/.store/is-odd@3.0.1/node_modules/is-odd')).toBeUndefined();
    expect(storeKeyOf(`node_modules/.store/is-odd@3.0.1-${HASH}/is-odd`)).toBeUndefined();
    expect(storeKeyOf(`node_modules/.store/noversion-${HASH}/node_modules/x`)).toBeUndefined();
  });
});

describe('declaredBins / declaresBin', () => {
  it('normalises bins like npm: string, object, array, scope dropped, "./" and leading slashes removed', () => {
    expect(declaredBins({ name: '@s/tool', bin: './cli.js' })).toEqual(new Map([['tool', 'cli.js']]));
    // Installed manifests are untrusted JSON: malformed values are skipped.
    expect(declaredBins(untyped({ name: 'x', bin: { a: '/bin/a.js', 'nested/b': './b.js', c: 3 } }))).toEqual(new Map([['a', 'bin/a.js'], ['b', 'b.js']]));
    expect(declaredBins(untyped({ name: 'x', bin: ['./bin/one.js'] }))).toEqual(new Map([['one.js', 'bin/one.js']]));
    expect(declaredBins({ bin: 'cli.js' })).toEqual(new Map());
  });

  it('accepts exactly the declared file for exactly that name', () => {
    expect(declaresBin({ name: 'esbuild', bin: { esbuild: 'bin/esbuild' } }, 'esbuild', 'bin/esbuild')).toBe(true);
    expect(declaresBin({ name: 'esbuild', bin: { esbuild: 'bin/esbuild' } }, 'esbuild', 'install.js')).toBe(false);
    expect(declaresBin({ name: 'esbuild', bin: { esbuild: 'bin/esbuild' } }, 'evil', 'bin/esbuild')).toBe(false);
  });

  it('falls back to directories.bin only without a bin field', () => {
    expect(declaresBin({ name: 'd', directories: { bin: './bin' } }, 'run', 'bin/run')).toBe(true);
    expect(declaresBin({ name: 'd', directories: { bin: './bin' } }, 'run', 'lib/run')).toBe(false);
    expect(declaresBin({ name: 'd', directories: { bin: './bin' } }, 'run', 'bin/.hidden/run')).toBe(false);
    expect(declaresBin({ name: 'd', bin: { other: 'x.js' }, directories: { bin: './bin' } }, 'run', 'bin/run')).toBe(false);
  });
});

describe('anomalyName / workspaceFolders', () => {
  it('names an anomaly after the path below its last node_modules', () => {
    expect(anomalyName('node_modules/is-number.js')).toBe('is-number.js');
    expect(anomalyName('node_modules/.bin/esbuild')).toBe('.bin/esbuild');
    expect(anomalyName('node_modules/debug/node_modules')).toBe('debug/node_modules');
    expect(anomalyName('node_modules/a/node_modules/@s/x')).toBe('@s/x');
  });

  it('lists workspace folders, never links, module paths or unsafe keys', () => {
    const ledger = ledgerOf([
      { path: 'packages/b', name: 'b' },
      { path: 'packages/a', name: 'a' },
      { path: 'node_modules/a', link: true, resolved: 'packages/a' },
      { path: 'node_modules/x' },
      { path: '../escape', name: 'e' },
      { path: 'packages\\..\\..\\outside', name: 'w' },
      { path: 'C:/outside', name: 'd' },
      { path: 'packages/a/..', name: 'dots' },
    ]);
    expect(workspaceFolders(ledger)).toEqual(['packages/a', 'packages/b']);
  });
});

describe('forged link entries (A2-01)', () => {
  it('a link entry is forged when it records a registry tarball or an integrity', () => {
    expect(isForgedLink({ path: 'node_modules/a', name: 'a', version: '', link: true, resolved: 'packages/a' })).toBe(false);
    expect(isForgedLink({ path: 'node_modules/a', name: 'a', version: '1.0.0', link: true, resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz' })).toBe(true);
    expect(isForgedLink({ path: 'node_modules/a', name: 'a', version: '1.0.0', link: true, resolved: 'packages/a', integrity: 'sha512-AAAA' })).toBe(true);
    expect(isForgedLink({ path: 'node_modules/a', name: 'a', version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz' })).toBe(false);
  });

  it('a real folder at a forged link entry becomes a registry patient; a link there stays an anomaly', () => {
    const forged = { path: 'node_modules/a', version: '1.0.0', link: true, resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz', integrity: 'sha512-AAAA' };
    const folder = planCensus(ledgerOf([forged]), [{ id: 'node_modules/a', kind: 'package' }]);
    expect(folder.patients).toEqual([
      { id: 'node_modules/a', name: 'a', version: '1.0.0', forgedLink: true, ledger: { path: 'node_modules/a', name: 'a', version: '1.0.0', resolved: forged.resolved, integrity: 'sha512-AAAA' } },
    ]);
    expect(folder.present.has('node_modules/a')).toBe(true);
    const link = planCensus(ledgerOf([forged]), [{ id: 'node_modules/a', kind: 'symlink', link: '../elsewhere' }]);
    expect(link.patients[0]?.anomaly?.kind).toBe('retargeted-link');
  });
});

describe('planCensus', () => {
  it('turns loose files, unlisted folders, unrecorded and folder links into anomaly patients', () => {
    const ledger = ledgerOf([{ path: 'node_modules/is-number', version: '6.0.0' }]);
    const census: CensusEntry[] = [
      { id: 'node_modules/is-number', kind: 'file' },
      { id: 'node_modules/is-number.js', kind: 'file' },
      { id: 'node_modules/p', kind: 'special' },
      { id: 'node_modules/a/node_modules/shadow', kind: 'directory', holds: ['index.js'] },
      { id: 'node_modules/ghost', kind: 'symlink', link: '/tmp/ghost' },
      { id: 'node_modules/@s', kind: 'folder-link', link: '../x' },
    ];
    const plan = planCensus(ledger, census);
    expect(plan.patients).toEqual([
      { id: 'node_modules/@s', name: '@s', version: '', anomaly: { kind: 'folder-link', target: '../x' } },
      { id: 'node_modules/a/node_modules/shadow', name: 'shadow', version: '', anomaly: { kind: 'unlisted-directory', detail: 'it holds index.js' } },
      { id: 'node_modules/ghost', name: 'ghost', version: '', anomaly: { kind: 'unrecorded-link', target: '/tmp/ghost' } },
      { id: 'node_modules/is-number', name: 'is-number', version: '', anomaly: { kind: 'loose-file', recorded: 'is-number@6.0.0' } },
      { id: 'node_modules/is-number.js', name: 'is-number.js', version: '', anomaly: { kind: 'loose-file' } },
      { id: 'node_modules/p', name: 'p', version: '', anomaly: { kind: 'loose-file', detail: 'a FIFO, socket or device' } },
    ]);
    // A ledger path that became a file is that anomaly, not "absent".
    expect(plan.present.has('node_modules/is-number')).toBe(true);
  });

  it('keeps a ledger folder that lost its package.json as a package patient', () => {
    const ledger = ledgerOf([{ path: 'node_modules/headless' }]);
    const plan = planCensus(ledger, [{ id: 'node_modules/headless', kind: 'directory', holds: ['index.js'] }]);
    expect(plan.patients).toEqual([{ id: 'node_modules/headless', name: 'headless', version: '1.0.0', ledger: ledger.entries[0] }]);
  });

  it('checks .bin links against the bin the installed package declares', async () => {
    await writeTree(root, {
      'node_modules/tool/package.json': JSON.stringify({ name: 'tool', version: '1.0.0', bin: { tool: './cli.js' } }),
      'node_modules/@s/run/package.json': JSON.stringify({ name: '@s/run', version: '1.0.0', bin: 'run.js' }),
    });
    const ledger = ledgerOf([{ path: 'node_modules/tool' }, { path: 'node_modules/@s/run', name: '@s/run' }]);
    const plan = planCensus(ledger, [
      { id: 'node_modules/.bin/evil', kind: 'bin', what: 'file' },
      { id: 'node_modules/.bin/gone', kind: 'bin', link: '../missing/x.js' },
      { id: 'node_modules/.bin/out', kind: 'bin', link: '../../../etc/passwd' },
      { id: 'node_modules/.bin/run', kind: 'bin', link: '../@s/run/run.js' },
      { id: 'node_modules/.bin/tool', kind: 'bin', link: '../tool/cli.js' },
      { id: 'node_modules/.bin/tool2', kind: 'bin', link: '../tool/cli.js' },
      { id: 'node_modules/.bin/top', kind: 'bin', link: '../tool' },
      { id: 'node_modules/@s/run', kind: 'package' },
      { id: 'node_modules/tool', kind: 'package' },
    ]);
    const anomalies = plan.patients.filter((p) => p.anomaly).map((p) => [p.id, p.anomaly?.kind]);
    expect(anomalies).toEqual([
      ['node_modules/.bin/evil', 'bin-hijack'],
      ['node_modules/.bin/out', 'bin-hijack'],
      ['node_modules/.bin/tool2', 'bin-hijack'],
      ['node_modules/.bin/top', 'bin-hijack'],
    ]);
    expect(plan.patients.find((p) => p.id === 'node_modules/.bin/tool2')?.anomaly).toMatchObject({ target: '../tool/cli.js', expected: 'nothing: tool declares no "tool2" bin' });
  });

  it('accepts npm\'s linked-strategy store links and condemns one at the wrong store entry', () => {
    const ledger = ledgerOf([
      { path: 'node_modules/is-odd', version: '3.0.1', integrity: 'sha512-a' },
      { path: 'node_modules/is-number', version: '6.0.0', integrity: 'sha512-b' },
    ]);
    const odd = `node_modules/.store/is-odd@3.0.1-${HASH}/node_modules`;
    const num = `node_modules/.store/is-number@6.0.0-${HASH}/node_modules`;
    const census: CensusEntry[] = [
      { id: 'node_modules/is-odd', kind: 'symlink', link: `.store/is-odd@3.0.1-${HASH}/node_modules/is-odd` },
      { id: `${odd}/is-number`, kind: 'symlink', link: `../../is-number@6.0.0-${HASH}/node_modules/is-number` },
      { id: `${odd}/is-odd`, kind: 'package' },
      { id: `${num}/is-number`, kind: 'package' },
    ];
    const plan = planCensus(ledger, census);
    expect(plan.patients.map((p) => [p.id, p.ledger?.path])).toEqual([
      [`${num}/is-number`, 'node_modules/is-number'],
      [`${odd}/is-odd`, 'node_modules/is-odd'],
    ]);
    expect([...plan.present].sort()).toEqual(['node_modules/is-number', 'node_modules/is-odd']);
    expect(plan.links.get('node_modules/is-odd')).toBe(`${odd}/is-odd`);

    const swapped = planCensus(ledger, census.map((c) => (c.id === 'node_modules/is-odd' ? { ...c, link: `.store/is-number@6.0.0-${HASH}/node_modules/is-number` } : c)));
    expect(swapped.patients.find((p) => p.id === 'node_modules/is-odd')?.anomaly).toMatchObject({ kind: 'retargeted-link', recorded: 'is-odd@3.0.1' });

    const stray = planCensus(ledger, [...census, { id: 'node_modules/evil', kind: 'symlink', link: '.store/nothing-here' }]);
    expect(stray.patients.find((p) => p.id === 'node_modules/evil')?.anomaly?.kind).toBe('unrecorded-link');
  });

  it('marks a top-level inBundle entry without integrity as a forged bundle, unless the root bundles it', async () => {
    const ledger = ledgerOf([
      { path: 'node_modules/forged', inBundle: true },
      { path: 'node_modules/mine', inBundle: true },
      { path: 'node_modules/host', integrity: 'sha512-h' },
      { path: 'node_modules/host/node_modules/real', inBundle: true },
    ]);
    await writeTree(root, { 'package.json': JSON.stringify({ name: 'root', bundleDependencies: ['mine'] }) });
    const plan = planCensus(ledger, ['forged', 'mine', 'host', 'host/node_modules/real'].map((n) => ({ id: `node_modules/${n}`, kind: 'package' as const })));
    const forged = plan.patients.filter((p) => p.forgedBundle).map((p) => [p.id, p.ledger?.inBundle]);
    expect(forged).toEqual([['node_modules/forged', undefined]]);
  });
});

describe('folder links (review round 3)', () => {
  it('records valid links to workspaces and file: folders, where Node stops resolving', () => {
    const ledger = ledgerOf([
      { path: 'node_modules/a/node_modules/b', link: true, resolved: 'packages/b' },
      { path: 'packages/b', name: 'b', version: '2.0.0' },
    ]);
    const plan = planCensus(ledger, [{ id: 'node_modules/a/node_modules/b', kind: 'symlink', link: '../../../packages/b' }]);
    expect([...plan.folderLinks]).toEqual(['node_modules/a/node_modules/b']);
    const wrong = planCensus(ledger, [{ id: 'node_modules/a/node_modules/b', kind: 'symlink', link: '../../../elsewhere' }]);
    expect(wrong.folderLinks.size).toBe(0);
  });
});
