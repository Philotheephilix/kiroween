import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Finding, OrganReport, PatientResult, Severity } from '../../src/types.js';
import { ORGANS } from '../../src/types.js';
import { exitCodeFor, overallVerdict, patientVerdict, voteFrom } from '../../src/verdict.js';

const organ = fc.constantFrom(...ORGANS);

const findingOf = (severities: Severity[]): fc.Arbitrary<Finding> =>
  fc.record({
    organ,
    severity: fc.constantFrom(...severities),
    code: fc.constantFrom('FILE_MODIFIED', 'PATCHED', 'FILE_GROWN', 'LEDGER_FORGED', 'STRAY_PACKAGE'),
    message: fc.string({ maxLength: 20 }),
  });

/** A report whose vote is derived the only legal way: voteFrom(findings, examined). */
const reportOf = (severities: Severity[]): fc.Arbitrary<OrganReport> =>
  fc.record({ organ, findings: fc.array(findingOf(severities), { maxLength: 4 }), examined: fc.boolean() }).map(({ organ: o, findings, examined }) => ({
    organ: o,
    vote: voteFrom(findings, examined),
    summary: 's',
    findings,
  }));

/** Arbitrary (possibly inconsistent) reports, as a hostile caller could hand-build them. */
const anyReport: fc.Arbitrary<OrganReport> = fc.record({
  organ,
  vote: fc.constantFrom('alive', 'monster', 'abstain' as const),
  summary: fc.string({ maxLength: 10 }),
  findings: fc.array(findingOf(['critical', 'warn', 'info']), { maxLength: 4 }),
});

const patientResult: fc.Arbitrary<PatientResult> = fc.record({
  id: fc.string({ minLength: 1, maxLength: 8 }),
  name: fc.string({ maxLength: 8 }),
  version: fc.constant('1.0.0'),
  verdict: fc.constantFrom('ALIVE', 'MONSTER', 'UNKNOWN' as const),
  organs: fc.constant([]),
});

describe('verdict properties', () => {
  // Feature: autopsy-crew, Property 1: One condemning organ is enough
  // Validates: Requirements 5.1, 5.2
  it('Property 1: any critical finding makes the patient a MONSTER', () => {
    fc.assert(
      fc.property(fc.array(anyReport, { maxLength: 6 }), fc.nat(), findingOf(['critical']), (reports, at, critical) => {
        const list = reports.length === 0 ? [{ organ: critical.organ, vote: 'alive' as const, summary: '', findings: [] }] : [...reports];
        const i = at % list.length;
        const target = list[i] as OrganReport;
        list[i] = { ...target, findings: [...target.findings, critical] };
        expect(patientVerdict(list)).toBe('MONSTER');
        // and the legal vote for that organ is monster
        expect(voteFrom(list[i]?.findings ?? [], true)).toBe('monster');
      }),
    );
  });

  // Feature: autopsy-crew, Property 2: No false alarms without evidence
  // Validates: Requirements 5.2
  it('Property 2: no critical findings and byte-diff alive ⇒ ALIVE', () => {
    fc.assert(
      fc.property(fc.array(reportOf(['warn', 'info']), { maxLength: 6 }), fc.array(findingOf(['warn', 'info']), { maxLength: 4 }), (others, byteFindings) => {
        const byteDiff: OrganReport = { organ: 'byte-diff', vote: voteFrom(byteFindings, true), summary: 's', findings: byteFindings };
        const reports = [byteDiff, ...others.filter((r) => r.organ !== 'byte-diff')];
        expect(byteDiff.vote).toBe('alive');
        expect(patientVerdict(reports)).toBe('ALIVE');
      }),
    );
  });

  // Feature: autopsy-crew, Property 3: Scan verdict is an existential over patients
  // Validates: Requirements 5.3
  it('Property 3: overall is MONSTER iff some patient is MONSTER, strict or not', () => {
    fc.assert(
      fc.property(fc.array(patientResult, { maxLength: 12 }), fc.boolean(), (results, strict) => {
        const anyMonster = results.some((r) => r.verdict === 'MONSTER');
        const overall = overallVerdict(results, strict);
        expect(overall === 'MONSTER').toBe(anyMonster);
        expect(exitCodeFor(overall) === 1).toBe(anyMonster);
        if (!strict) expect(overall).not.toBe('UNKNOWN');
      }),
    );
  });
});
