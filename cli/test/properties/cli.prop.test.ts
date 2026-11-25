import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FINDING_CODES } from '../../src/catalogue.js';
import { main } from '../../src/cli.js';
import { emptyScanError, gateResult } from '../../src/gate.js';
import { createStyle } from '../../src/render/ansi.js';
import { githubAnnotations, githubStepSummary } from '../../src/render/github.js';
import { formatReport } from '../../src/render/report.js';
import { sortResults } from '../../src/scan.js';
import { ORGANS } from '../../src/types.js';
import type { AbsentPackage, Finding, OrganReport, PatientResult, ScanResult } from '../../src/types.js';
import { exitCodeFor, overallVerdict, patientVerdict, summarize, voteFrom } from '../../src/verdict.js';

/**
 * Feature: cli-and-ci. Arbitrary scan results are built the way scan() builds
 * them: votes from findings, verdicts from votes, sorted patients.
 */

/** Any text at all: control bytes, ESC, lone surrogates, newlines. */
const anyText = fc.string({ unit: 'binary', maxLength: 40 });
const npmName = fc.oneof(
  fc.stringMatching(/^[a-z][a-z0-9._-]{0,20}$/),
  fc.tuple(fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/), fc.stringMatching(/^[a-z][a-z0-9._-]{0,15}$/)).map(([scope, name]) => `@${scope}/${name}`),
);
const semver = fc.tuple(fc.nat(30), fc.nat(30), fc.nat(30)).map(([a, b, c]) => `${a}.${b}.${c}`);

function findingArb(text: fc.Arbitrary<string>): fc.Arbitrary<Finding> {
  return fc.record(
    {
      organ: fc.constantFrom(...ORGANS),
      severity: fc.constantFrom('critical' as const, 'warn' as const, 'info' as const),
      code: fc.constantFrom(...FINDING_CODES),
      message: text,
      file: text,
      detail: fc.array(text, { maxLength: 15 }).map((lines) => lines.join('\n')),
    },
    { requiredKeys: ['organ', 'severity', 'code', 'message'] },
  );
}

function organArb(text: fc.Arbitrary<string>): fc.Arbitrary<OrganReport> {
  return fc.record({ organ: fc.constantFrom(...ORGANS), examined: fc.boolean(), summary: text, findings: fc.array(findingArb(text), { maxLength: 3 }) }).map(({ organ, examined, summary, findings }) => ({
    organ,
    vote: voteFrom(findings, examined),
    summary,
    findings,
  }));
}

function patientArb(name: fc.Arbitrary<string>, version: fc.Arbitrary<string>, text: fc.Arbitrary<string>): fc.Arbitrary<PatientResult> {
  return fc
    .record(
      {
        name,
        version,
        nested: fc.boolean(),
        organs: fc.array(organArb(text), { maxLength: 4 }),
        bodySource: fc.constantFrom('cache' as const, 'registry' as const),
        reanimationError: fc.record({ reason: fc.constantFrom('OFFLINE_CACHE_MISS' as const, 'FETCH_FAILED' as const, 'NO_INTEGRITY' as const), message: text }),
      },
      { requiredKeys: ['name', 'version', 'nested', 'organs'] },
    )
    .map(({ nested, organs, ...rest }) => ({
      id: `node_modules/${nested ? 'host/node_modules/' : ''}${rest.name}`,
      ...rest,
      verdict: patientVerdict(organs),
      organs,
    }));
}

function scanResultArb(name: fc.Arbitrary<string>, version: fc.Arbitrary<string>, text: fc.Arbitrary<string>): fc.Arbitrary<{ result: ScanResult; strict: boolean }> {
  const absent: fc.Arbitrary<AbsentPackage> = fc.record({ id: text, name: text, version: text, reason: fc.constantFrom('optional' as const, 'dev' as const, 'peer' as const, 'missing' as const) });
  return fc
    .record({
      patients: fc.uniqueArray(patientArb(name, version, text), { maxLength: 12, selector: (p) => p.id }),
      absent: fc.array(absent, { maxLength: 4 }),
      strict: fc.boolean(),
      offline: fc.boolean(),
      durationMs: fc.nat(100_000),
      root: text,
    })
    .map(({ patients, absent, strict, offline, durationMs, root }) => {
      const sorted = sortResults(patients);
      const result: ScanResult = {
        tool: { name: 'dependency-guard', version: '0.1.0' },
        root,
        lockfile: `${root}/package-lock.json`,
        lockfileVersion: 3,
        offline,
        verdict: overallVerdict(sorted, strict),
        summary: summarize(sorted, durationMs),
        patients: sorted,
        absent,
      };
      return { result, strict };
    });
}

const hostileResults = scanResultArb(anyText, anyText, anyText);
const realisticResults = scanResultArb(npmName, semver, anyText);

function ioFor(result: ScanResult, env: NodeJS.ProcessEnv = {}): { io: Parameters<typeof main>[1]; out: string[] } {
  const out: string[] = [];
  return {
    out,
    io: {
      stdout: { write: (c: string) => (out.push(c), true), isTTY: false },
      stderr: { write: () => true },
      env,
      cwd: '/',
      locate: (dir: string) => ({ dir }),
      scan: async () => result,
    },
  };
}

describe('Feature: cli-and-ci properties', () => {
  // Feature: cli-and-ci, Property 1: JSON mode is pure JSON
  // Validates: Requirements 2.6
  it('Property 1: --json prints one document that deep-equals the gated result (or nothing, for a refused scan)', async () => {
    await fc.assert(
      fc.asyncProperty(hostileResults, fc.boolean(), async ({ result }, github) => {
        const { io, out } = ioFor(result, github ? { GITHUB_ACTIONS: 'true' } : {});
        const exit = await main(['--json'], io);
        if (emptyScanError(result) !== undefined) {
          expect(exit).toBe(2);
          expect(out.join('')).toBe('');
          return;
        }
        expect(JSON.parse(out.join(''))).toEqual(gateResult(result));
      }),
    );
  });

  // Feature: cli-and-ci, Property 2: Colourless means colourless
  // Validates: Requirements 2.2
  it('Property 2: formatReport with colour disabled contains no ESC byte', () => {
    fc.assert(
      fc.property(hostileResults, fc.boolean(), fc.boolean(), ({ result }, all, verbose) => {
        expect(formatReport(result, { style: createStyle(false), all, verbose })).not.toContain('\x1b');
      }),
    );
  });

  // Feature: cli-and-ci, Property 3: Every monster is named
  // Validates: Requirements 2.3, 4.1
  it('Property 3: every MONSTER name@version appears in the report and the annotations', () => {
    fc.assert(
      fc.property(realisticResults, fc.boolean(), ({ result }, colour) => {
        const report = formatReport(result, { style: createStyle(colour) });
        const annotations = githubAnnotations(result).join('\n');
        for (const p of result.patients.filter((r) => r.verdict === 'MONSTER')) {
          expect(report).toContain(`${p.name}@${p.version}`);
          expect(annotations).toContain(`${p.name}@${p.version}`);
        }
      }),
    );
  });

  // Feature: cli-and-ci, Property 5: UNKNOWN is never shown as ALIVE
  // Validates: Requirements 2.5, 4.1
  it('Property 5: the report and the step summary never say ALIVE overall while a body is UNKNOWN', () => {
    fc.assert(
      fc.property(realisticResults, ({ result }) => {
        const shown = gateResult(result);
        const verdictLine = formatReport(shown, { style: createStyle(false) }).split('\n').find((l) => l.startsWith('VERDICT ')) ?? '';
        const heading = githubStepSummary(shown).split('\n')[0] ?? '';
        const unknown = result.patients.some((p) => p.verdict === 'UNKNOWN');
        expect(verdictLine.includes('ALIVE')).toBe(!unknown && result.verdict === 'ALIVE');
        expect(heading.includes('✓ ALIVE')).toBe(!unknown && result.verdict === 'ALIVE');
      }),
    );
  });

  // Feature: cli-and-ci, Property 4: Exit code agrees with verdict
  // Validates: Requirements 3.1
  it('Property 4: the exit code is 1 iff some patient is a MONSTER, 3 iff UNKNOWN fails the gate (pure and through main)', async () => {
    await fc.assert(
      fc.asyncProperty(realisticResults, async ({ result, strict }) => {
        const anyMonster = result.patients.some((p) => p.verdict === 'MONSTER');
        const anyUnknown = result.patients.some((p) => p.verdict === 'UNKNOWN');
        const anyAlive = result.patients.some((p) => p.verdict === 'ALIVE');
        const code = exitCodeFor(gateResult(result).verdict);
        expect(code === 1).toBe(anyMonster);
        expect(exitCodeFor(overallVerdict(result.patients, strict)) === 1).toBe(anyMonster);
        const { io } = ioFor(result);
        const exit = await main(strict ? ['--strict'] : [], io);
        if (emptyScanError(result) !== undefined) {
          expect(exit).toBe(2);
          return;
        }
        expect(exit).toBe(code);
        expect(exit === 3).toBe(!anyMonster && anyUnknown && (strict || !anyAlive));
      }),
    );
  });
});
