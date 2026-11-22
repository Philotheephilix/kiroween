import { describe, expect, it } from 'vitest';
import type { Finding, OrganReport, PatientResult, Verdict } from '../src/types.js';
import { EXIT } from '../src/types.js';
import { compareFindings, exitCodeFor, overallVerdict, patientVerdict, sortFindings, summarize, voteFrom } from '../src/verdict.js';

const f = (severity: Finding['severity'], code: string, file?: string, message = code): Finding => ({
  organ: 'byte-diff',
  severity,
  code,
  message,
  ...(file !== undefined ? { file } : {}),
});

const report = (organ: OrganReport['organ'], vote: OrganReport['vote'], findings: Finding[] = []): OrganReport => ({ organ, vote, summary: '', findings });

const patient = (id: string, verdict: Verdict): PatientResult => ({ id, name: id, version: '1.0.0', verdict, organs: [] });

describe('voteFrom (Req 5.1)', () => {
  it('votes monster on any critical finding, even when nothing was examined', () => {
    expect(voteFrom([f('info', 'A'), f('critical', 'B')], true)).toBe('monster');
    expect(voteFrom([f('critical', 'B')], false)).toBe('monster');
  });
  it('votes alive when examined without critical findings', () => {
    expect(voteFrom([], true)).toBe('alive');
    expect(voteFrom([f('warn', 'W'), f('info', 'I')], true)).toBe('alive');
  });
  it('abstains when not examined', () => {
    expect(voteFrom([], false)).toBe('abstain');
    expect(voteFrom([f('warn', 'ORGAN_ERROR')], false)).toBe('abstain');
  });
});

describe('sortFindings (Req 5.4)', () => {
  it('orders critical → warn → info, then file (file-less first), then code', () => {
    const sorted = sortFindings([
      f('info', 'Z', 'a.js'),
      f('warn', 'B', 'b.js'),
      f('critical', 'C', 'z.js'),
      f('warn', 'A', 'b.js'),
      f('critical', 'C', 'a.js'),
      f('warn', 'Q'),
    ]);
    expect(sorted.map((x) => `${x.severity}:${x.file ?? ''}:${x.code}`)).toEqual([
      'critical:a.js:C',
      'critical:z.js:C',
      'warn::Q',
      'warn:b.js:A',
      'warn:b.js:B',
      'info:a.js:Z',
    ]);
  });
  it('does not mutate its input and breaks ties by message', () => {
    const input = [f('warn', 'A', 'x', 'second'), f('warn', 'A', 'x', 'first')];
    const sorted = sortFindings(input);
    expect(sorted.map((x) => x.message)).toEqual(['first', 'second']);
    expect(input.map((x) => x.message)).toEqual(['second', 'first']);
  });
  it('is locale-independent (code-unit order)', () => {
    expect(compareFindings(f('warn', 'a', 'B.js'), f('warn', 'a', 'a.js'))).toBeLessThan(0);
  });
});

describe('patientVerdict (Req 5.2)', () => {
  it('is MONSTER when any organ condemns', () => {
    expect(patientVerdict([report('byte-diff', 'alive'), report('graph-drift', 'monster', [f('critical', 'IDENTITY_SWAP')])])).toBe('MONSTER');
  });
  it('is MONSTER on a critical finding even if the vote says otherwise', () => {
    expect(patientVerdict([report('byte-diff', 'alive'), report('provenance', 'alive', [f('critical', 'LEDGER_FORGED')])])).toBe('MONSTER');
  });
  it('is UNKNOWN when byte-diff abstained or is absent', () => {
    expect(patientVerdict([report('byte-diff', 'abstain'), report('provenance', 'alive')])).toBe('UNKNOWN');
    expect(patientVerdict([report('provenance', 'alive')])).toBe('UNKNOWN');
    expect(patientVerdict([])).toBe('UNKNOWN');
  });
  it('is ALIVE when byte-diff examined and nobody condemns, whatever the others did', () => {
    expect(patientVerdict([report('byte-diff', 'alive', [f('warn', 'PATCHED')]), report('provenance', 'abstain'), report('script-sniffer', 'alive')])).toBe('ALIVE');
  });
});

describe('overallVerdict (Req 5.3) and exit codes', () => {
  it('MONSTER wins regardless of strict', () => {
    const results = [patient('a', 'ALIVE'), patient('b', 'UNKNOWN'), patient('c', 'MONSTER')];
    expect(overallVerdict(results, false)).toBe('MONSTER');
    expect(overallVerdict(results, true)).toBe('MONSTER');
  });
  it('UNKNOWN only under strict', () => {
    const results = [patient('a', 'ALIVE'), patient('b', 'UNKNOWN')];
    expect(overallVerdict(results, false)).toBe('ALIVE');
    expect(overallVerdict(results, true)).toBe('UNKNOWN');
  });
  it('an empty scan is ALIVE', () => {
    expect(overallVerdict([], true)).toBe('ALIVE');
  });
  it('maps verdicts to the EXIT codes', () => {
    expect(exitCodeFor('ALIVE')).toBe(EXIT.ALIVE);
    expect(exitCodeFor('MONSTER')).toBe(EXIT.MONSTER);
    expect(exitCodeFor('UNKNOWN')).toBe(EXIT.UNKNOWN_STRICT);
  });
});

describe('summarize', () => {
  it('counts verdicts and passes the duration through', () => {
    expect(summarize([patient('a', 'ALIVE'), patient('b', 'MONSTER'), patient('c', 'UNKNOWN'), patient('d', 'ALIVE')], 420)).toEqual({
      examined: 4,
      alive: 2,
      monster: 1,
      unknown: 1,
      durationMs: 420,
    });
  });
});
