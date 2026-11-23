import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { byteDiff } from '../../src/crew/byte-diff.js';
import { CREW } from '../../src/crew/index.js';
import { scriptSniffer } from '../../src/crew/script-sniffer.js';
import { INSTALL_SCRIPTS, publishedInstallScripts } from '../../src/crew/shared.js';
import type { Body, ExamContext, InstalledBody, PackageManifest } from '../../src/types.js';
import { fakeRegistry, makeBody, makeContext, makeInstalled, makeLedgerEntry, makeSigningKey, manifestText, scenario, signedManifest, toBuffer } from '../helpers/bodies.js';
import type { Tree } from '../helpers/bodies.js';

// ───────────────────────────── generators ─────────────────────────────

const segment = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,7}$/);
const extension = fc.constantFrom('.js', '.cjs', '.mjs', '.ts', '.d.ts', '.json', '.md', '.txt', '.map', '');
const filePath = fc.tuple(fc.array(segment, { maxLength: 2 }), segment, extension).map(([dirs, base, ext]) => [...dirs, `${base}${ext}`].join('/'));
const content: fc.Arbitrary<string | Buffer> = fc.oneof(
  fc.string({ maxLength: 160 }),
  fc.array(fc.string({ maxLength: 40 }), { maxLength: 8 }).map((lines) => `${lines.join('\n')}\n`),
  fc.uint8Array({ maxLength: 160 }).map((a) => Buffer.from(a)),
);
/** A published file tree (never a package.json or a root *.gyp file: those are added on purpose). */
const tree: fc.Arbitrary<Tree> = fc.dictionary(filePath, content, { minKeys: 1, maxKeys: 8 }).map((t) => {
  const { 'package.json': _drop, ...rest } = t;
  return Object.keys(rest).length > 0 ? rest : { 'index.js': 'module.exports = 1;\n' };
});

const scriptText = fc.string({ minLength: 1, maxLength: 40 });
const scripts = fc.dictionary(fc.constantFrom('preinstall', 'install', 'postinstall', 'prepare', 'test', 'build'), scriptText, { maxKeys: 3 });
const manifest: fc.Arbitrary<PackageManifest> = fc.record(
  { scripts, bin: fc.constantFrom(undefined, 'index.js', { tool: './cli.js' }), gypfile: fc.constantFrom(undefined, false) },
  { requiredKeys: [] },
).map((m) => ({ name: 'pkg', version: '1.0.0', ...Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined)) }));

/** A package: tree + package.json (+ maybe a root binding.gyp). */
const packageTree: fc.Arbitrary<Tree> = fc.tuple(tree, manifest, fc.boolean()).map(([t, m, gyp]) => ({
  ...t,
  'package.json': manifestText(m),
  ...(gyp ? { 'binding.gyp': '{ "targets": [] }\n' } : {}),
}));

function ctxFor(published: Tree, installed: Tree): ExamContext {
  return scenario({ published, installed }).ctx;
}

function hasInstallScript(published: Tree): boolean {
  const body = makeBody(published);
  return Object.keys(publishedInstallScripts(body.manifest, body.files)).length > 0;
}

// ───────────────────────────── properties ─────────────────────────────

describe('autopsy crew properties', () => {
  // Feature: autopsy-crew, Property 4: A true body passes its own autopsy
  // Validates: Requirements 1.1
  it('Property 4: an installed body identical to the true body is alive with no warn or critical findings', async () => {
    await fc.assert(
      fc.asyncProperty(packageTree, async (published) => {
        const report = await byteDiff.examine(ctxFor(published, { ...published }));
        expect(report.vote).toBe('alive');
        expect(report.findings.filter((f) => f.severity !== 'info')).toEqual([]);
      }),
    );
  });

  // Feature: autopsy-crew, Property 5: Any single-byte stitch is caught and located
  // Validates: Requirements 1.1
  it('Property 5: changing one byte of one file yields exactly one FILE_MODIFIED naming it', async () => {
    const stitched = packageTree.chain((published) => {
      const files = Object.keys(published).sort();
      return fc.record({ published: fc.constant(published), file: fc.constantFrom(...files), at: fc.nat(), delta: fc.integer({ min: 1, max: 255 }) });
    });
    await fc.assert(
      fc.asyncProperty(stitched, async ({ published, file, at, delta }) => {
        const original = toBuffer(published[file] as string | Buffer);
        const changed = Buffer.from(original);
        const stitchedBytes = changed.length === 0 ? Buffer.from([delta]) : changed;
        if (changed.length > 0) {
          const i = at % changed.length;
          changed[i] = ((changed[i] as number) + delta) % 256;
        }
        const report = await byteDiff.examine(ctxFor(published, { ...published, [file]: stitchedBytes }));
        const modified = report.findings.filter((f) => f.code === 'FILE_MODIFIED');
        expect(modified).toHaveLength(1);
        expect(modified[0]?.file).toBe(file);
        expect(report.vote).toBe('monster');
      }),
    );
  });

  // Feature: autopsy-crew, Property 6: Stitched-in code is caught unless an install script explains it
  // Validates: Requirements 1.2, 1.3
  it('Property 6: an added code-like file is FILE_ADDED (critical) unless a published install script grew it in a folder of its own', async () => {
    const codeFile = fc.tuple(fc.array(segment, { maxLength: 2 }), segment, fc.constantFrom('.js', '.cjs', '.mjs', '.node', '.sh', '.ts', '.wasm', '')).map(([d, b, e]) => [...d, `${b}${e}`].join('/'));
    const scriptName = fc.tuple(segment, fc.constantFrom('.js', '.cjs', '.mjs', '.ts')).map(([b, e]) => `${b}${e}`);
    await fc.assert(
      fc.asyncProperty(packageTree, codeFile, scriptName, content, async (published, added, beside, body) => {
        fc.pre(!Object.hasOwn(published, added) && !Object.hasOwn(published, beside));
        if (hasInstallScript(published)) {
          // Generated segments never start with an upper-case letter: "Zgrown/" is a folder the true body lacks.
          const grown = await byteDiff.examine(ctxFor(published, { ...published, [`Zgrown/${added}`]: body }));
          expect(grown.findings.filter((f) => f.code === 'FILE_ADDED')).toEqual([]);
          expect(grown.findings.map((f) => f.code)).toContain('FILE_GROWN');
          expect(grown.vote).toBe('alive');
          // JavaScript beside published files (the package root always is) is never growth.
          const stitched = await byteDiff.examine(ctxFor(published, { ...published, [beside]: body }));
          expect(stitched.findings.filter((f) => f.code === 'FILE_ADDED')).toMatchObject([{ severity: 'critical', file: beside }]);
          expect(stitched.vote).toBe('monster');
        } else {
          const report = await byteDiff.examine(ctxFor(published, { ...published, [added]: body }));
          const flagged = report.findings.filter((f) => f.code === 'FILE_ADDED');
          expect(flagged).toHaveLength(1);
          expect(flagged[0]).toMatchObject({ severity: 'critical', file: added });
          expect(report.vote).toBe('monster');
        }
      }),
    );
  });

  // Feature: autopsy-crew, Property 7: Stitched-in install scripts are caught
  // Validates: Requirements 2.1
  it('Property 7: any injected preinstall/install/postinstall that differs from the published one makes script-sniffer vote monster', async () => {
    await fc.assert(
      fc.asyncProperty(packageTree, fc.constantFrom(...INSTALL_SCRIPTS), scriptText, async (published, name, injected) => {
        const body = makeBody(published);
        fc.pre(publishedInstallScripts(body.manifest, body.files)[name] !== injected);
        const m = { ...body.manifest, scripts: { ...(body.manifest.scripts ?? {}), [name]: injected } };
        const report = await scriptSniffer.examine(ctxFor(published, { ...published, 'package.json': manifestText(m) }));
        expect(report.vote).toBe('monster');
      }),
    );
  });

  // Feature: autopsy-crew, Property 8: Determinism
  // Validates: Requirements 5.4
  it('Property 8: the same patient examined twice, or with map insertion order shuffled, gives deep-equal reports', async () => {
    const key = makeSigningKey('SHA256:prop-key');
    const mutated = packageTree.chain((published) =>
      fc.record({
        published: fc.constant(published),
        edits: fc.dictionary(fc.oneof(fc.constantFrom(...Object.keys(published)), filePath), fc.option(content, { nil: undefined }), { maxKeys: 4 }),
        seed: fc.array(fc.nat(), { minLength: 32, maxLength: 32 }),
      }),
    );
    const shuffle = <T>(items: T[], seed: number[]): T[] =>
      items.map((item, i) => ({ item, k: seed[i % seed.length] ?? 0, i })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.item);
    const reorder = (t: Tree, seed: number[]): Tree => Object.fromEntries(shuffle(Object.entries(t), seed));

    const examineAll = async (published: Tree, installed: Tree, seed?: number[]) => {
      const pub = seed ? reorder(published, seed) : published;
      const inst = seed ? reorder(installed, [...seed].reverse()) : installed;
      const body: Body = makeBody(pub);
      const disk: InstalledBody = makeInstalled(inst);
      if (seed) {
        body.files = new Map(shuffle([...body.files], seed));
        disk.files = new Map(shuffle([...disk.files], [...seed].reverse()));
      }
      const manifestFor = signedManifest('pkg', '1.0.0', body.integrity, key);
      const registry = fakeRegistry({ manifests: { 'pkg@1.0.0': manifestFor }, keys: [key.registryKey] });
      const ctx = makeContext({
        patient: { id: 'node_modules/pkg', name: 'pkg', version: '1.0.0', ledger: makeLedgerEntry({ name: 'pkg', version: '1.0.0', integrity: body.integrity }), installed: disk },
        body,
        registry,
      });
      const reports = [];
      for (const organ of CREW) reports.push(await organ.examine(ctx));
      return reports;
    };

    await fc.assert(
      fc.asyncProperty(mutated, async ({ published, edits, seed }) => {
        const installed: Tree = { ...published };
        for (const [file, value] of Object.entries(edits)) {
          if (value === undefined) delete installed[file];
          else installed[file] = value;
        }
        const first = await examineAll(published, installed);
        const again = await examineAll(published, installed);
        const shuffled = await examineAll(published, installed, seed);
        expect(again).toEqual(first);
        expect(shuffled).toEqual(first);
      }),
      { numRuns: 60 },
    );
  });
});
