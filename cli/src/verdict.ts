import { EXIT } from './types.js';
import type { Finding, OrganReport, PatientResult, ScanSummary, Severity, Verdict, Vote } from './types.js';

/**
 * The vote, as pure functions of the organ reports (Requirement 5).
 * Nothing here reads the disk, the network or the clock.
 */

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, warn: 1, info: 2 };

/** Code-unit order: deterministic across locales, unlike localeCompare. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Req 5.1: monster if any finding is critical, else alive if examined, else abstain. */
export function voteFrom(findings: readonly Finding[], examined: boolean): Vote {
  if (findings.some((f) => f.severity === 'critical')) return 'monster';
  return examined ? 'alive' : 'abstain';
}

/** Total order: severity (critical → warn → info), then file (file-less first), then code, message, detail. */
export function compareFindings(a: Finding, b: Finding): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    compareText(a.file ?? '', b.file ?? '') ||
    compareText(a.code, b.code) ||
    compareText(a.message, b.message) ||
    compareText(a.detail ?? '', b.detail ?? '') ||
    compareText(a.organ, b.organ)
  );
}

/** Req 5.4: a sorted copy; the input is not mutated. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(compareFindings);
}

/**
 * Req 5.2: MONSTER if any organ condemns (a `monster` vote or any critical
 * finding), UNKNOWN if byte-diff did not examine the body, otherwise ALIVE.
 */
export function patientVerdict(reports: readonly OrganReport[]): Verdict {
  const condemned = reports.some((r) => r.vote === 'monster' || r.findings.some((f) => f.severity === 'critical'));
  if (condemned) return 'MONSTER';
  const byteDiff = reports.find((r) => r.organ === 'byte-diff');
  if (!byteDiff || byteDiff.vote !== 'alive') return 'UNKNOWN';
  return 'ALIVE';
}

/** Req 5.3: MONSTER if any patient is; else UNKNOWN under strict if any patient is; else ALIVE. */
export function overallVerdict(results: readonly PatientResult[], strict: boolean): Verdict {
  if (results.some((r) => r.verdict === 'MONSTER')) return 'MONSTER';
  if (strict && results.some((r) => r.verdict === 'UNKNOWN')) return 'UNKNOWN';
  return 'ALIVE';
}

/** Exit code for an overall verdict (UNKNOWN only arises overall under --strict). */
export function exitCodeFor(verdict: Verdict): number {
  switch (verdict) {
    case 'ALIVE':
      return EXIT.ALIVE;
    case 'MONSTER':
      return EXIT.MONSTER;
    case 'UNKNOWN':
      return EXIT.UNKNOWN_STRICT;
  }
}

export function summarize(results: readonly PatientResult[], durationMs: number): ScanSummary {
  let alive = 0;
  let monster = 0;
  let unknown = 0;
  for (const r of results) {
    if (r.verdict === 'ALIVE') alive++;
    else if (r.verdict === 'MONSTER') monster++;
    else unknown++;
  }
  return { examined: results.length, alive, monster, unknown, durationMs };
}
