import { describe, expect, it } from 'vitest';
import { graphDrift } from '../../src/crew/graph-drift.js';
import { manifestText, scenario, smallPackage } from '../helpers/bodies.js';

describe('graph-drift', () => {
  it('a package that matches its ledger entry', async () => {
    const { ctx } = scenario({ published: smallPackage() });
    expect(await graphDrift.examine(ctx)).toEqual({ organ: 'graph-drift', vote: 'alive', summary: 'matches the ledger', findings: [] });
  });

  it('STRAY_PACKAGE: on disk, not in the ledger (Req 4.1)', async () => {
    const { ctx } = scenario({ name: 'ghost', version: '6.6.6', published: smallPackage({ name: 'ghost', version: '6.6.6' }), ledger: null });
    const report = await graphDrift.examine(ctx);
    expect(report).toEqual({
      organ: 'graph-drift',
      vote: 'alive',
      summary: 'stray: on disk, not in the ledger',
      findings: [
        {
          organ: 'graph-drift',
          severity: 'warn',
          code: 'STRAY_PACKAGE',
          message: 'ghost@6.6.6 sits at node_modules/ghost but is not in the ledger',
          detail: 'npm did not install this package from the lockfile; something else put it there',
        },
      ],
    });
  });

  it('IDENTITY_SWAP: the installed package.json names another package (Req 4.2)', async () => {
    const { ctx } = scenario({ name: 'lodash', version: '4.17.21', published: smallPackage(), installed: { 'package.json': manifestText({ name: 'lodash-evil', version: '4.17.21' }) } });
    const report = await graphDrift.examine(ctx);
    expect(report.vote).toBe('monster');
    expect(report.summary).toBe('identity swap: lodash-evil posing as lodash');
    expect(report.findings).toEqual([
      {
        organ: 'graph-drift',
        severity: 'critical',
        code: 'IDENTITY_SWAP',
        message: 'node_modules/lodash holds lodash-evil, but the ledger records lodash',
        file: 'package.json',
        detail: 'ledger:    lodash@4.17.21\ninstalled: lodash-evil@4.17.21',
      },
    ]);
  });

  it('npm aliases are not swaps: the ledger records the real name', async () => {
    const { ctx } = scenario({ name: 'lodash', version: '3.10.1', id: 'node_modules/lodash-legacy', published: smallPackage(), installed: { 'package.json': manifestText({ name: 'lodash', version: '3.10.1' }) } });
    expect((await graphDrift.examine(ctx)).findings).toEqual([]);
  });

  it('VERSION_DRIFT: the installed version differs from the ledger (Req 4.3)', async () => {
    const { ctx } = scenario({ name: 'pkg', version: '1.0.0', published: smallPackage(), installed: { 'package.json': manifestText({ name: 'pkg', version: '1.0.1' }) } });
    const report = await graphDrift.examine(ctx);
    expect(report.vote).toBe('alive');
    expect(report.findings).toMatchObject([{ code: 'VERSION_DRIFT', severity: 'warn', message: "installed version 1.0.1 differs from the ledger's 1.0.0" }]);
  });

  it('NO_INTEGRITY_RECORDED for registry entries without integrity (Req 4.4)', async () => {
    const { ctx } = scenario({ published: smallPackage(), ledger: { integrity: undefined } });
    expect((await graphDrift.examine(ctx)).findings).toMatchObject([{ code: 'NO_INTEGRITY_RECORDED', severity: 'warn', message: 'the ledger records no integrity for pkg@1.0.0' }]);
  });

  it('bundled dependencies carry no integrity of their own, and that is fine', async () => {
    const { ctx } = scenario({ published: smallPackage(), ledger: { integrity: undefined, resolved: undefined, inBundle: true } });
    expect((await graphDrift.examine(ctx)).findings).toEqual([]);
  });

  it('NON_REGISTRY_SOURCE for git, file and link entries (info only)', async () => {
    for (const ledger of [{ resolved: 'git+ssh://git@github.com/o/r.git#0123abc', integrity: undefined }, { resolved: 'file:../lib', integrity: undefined }, { link: true, resolved: 'packages/a', integrity: undefined }]) {
      const { ctx } = scenario({ published: smallPackage(), ledger });
      const report = await graphDrift.examine(ctx);
      expect(report.vote).toBe('alive');
      expect(report.summary).toBe('matches the ledger (not a registry source)');
      expect(report.findings.map((f) => `${f.code}:${f.severity}`)).toEqual(['NON_REGISTRY_SOURCE:info']);
    }
  });

  it('INSECURE_RESOLVED for plain http', async () => {
    const { ctx } = scenario({ published: smallPackage(), ledger: { resolved: 'http://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz' } });
    expect((await graphDrift.examine(ctx)).findings).toMatchObject([{ code: 'INSECURE_RESOLVED', severity: 'warn', detail: 'http://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz' }]);
  });

  it('several scars are summarised', async () => {
    const { ctx } = scenario({ published: smallPackage(), installed: { 'package.json': manifestText({ name: 'pkg', version: '2.0.0' }) }, ledger: { integrity: undefined, resolved: 'http://r.example/pkg.tgz' } });
    const report = await graphDrift.examine(ctx);
    expect(report.summary).toBe('3 scars, none fatal');
    expect(report.findings.map((f) => f.code)).toEqual(['INSECURE_RESOLVED', 'NO_INTEGRITY_RECORDED', 'VERSION_DRIFT']);
  });

  it('an unreadable package.json is left to the other organs', async () => {
    const { ctx } = scenario({ published: smallPackage(), installed: { 'package.json': '{oops' } });
    expect(await graphDrift.examine(ctx)).toMatchObject({ vote: 'alive', findings: [] });
  });
});
