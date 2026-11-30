import path from 'node:path';
import type { Finding, OrganReport, PatientResult, ScanResult, Severity, Verdict, Vote } from '../types.js';
import { createStyle, truncate } from './ansi.js';
import type { Style } from './ansi.js';

/**
 * The plain report: what CI logs, `--no-color` terminals and the MCP server
 * show. Pure functions of a ScanResult (Requirements 2.3–2.5); layout in
 * .kiro/specs/cli-and-ci/design.md, "Report format".
 */

export interface ReportOptions {
  style: Style;
  /** List every ALIVE body, however many were examined. */
  all?: boolean;
  /** Also show info findings of the listed bodies (and absent packages npm skipped on purpose). */
  verbose?: boolean;
  /** Terminal width in cells: the rule and organ summaries are fitted to it. Unset: nothing is cut. */
  width?: number;
  /** The reader is an agent (MCP), not a shell: no rule, and no hints that name CLI flags. */
  agent?: boolean;
  /** Quote evidence lines (diff lines, script text) under findings (default true). */
  evidence?: boolean;
}

export interface HeaderInfo {
  version: string;
  root: string;
  lockfile: string;
  /** Omitted while it is not known yet (the live view's header). */
  lockfileVersion?: number;
  total: number;
  offline: boolean;
}

/** ALIVE bodies are listed one per line up to this many examined (Req 2.4). */
export const ALIVE_LIST_LIMIT = 40;
/** Evidence lines shown under one finding. */
export const EVIDENCE_LINES = 12;
/** Absent packages listed by name before the rest are counted. */
const ABSENT_LIST_LIMIT = 10;
const ORGAN_COLUMN = 16;
const RULE_WIDTH = 56;

/**
 * The overall verdict as the report states it. UNVERIFIED: no monster, but
 * some bodies are UNKNOWN, so the pass is partial and never shown as ALIVE.
 */
export type Headline = Verdict | 'UNVERIFIED';

const VERDICT_GLYPH: Record<Headline, string> = { MONSTER: '☠', UNKNOWN: '?', UNVERIFIED: '?', ALIVE: '✓' };
const VOTE_GLYPH: Record<Vote, string> = { monster: '✗', alive: '✓', abstain: '·' };
const SEVERITY_GLYPH: Record<Severity, string> = { critical: '✗', warn: '~', info: 'i' };

export const NEXT_STEP = {
  ALIVE: 'Every examined body matches what was published.',
  MONSTER: 'Something was stitched into node_modules after publication. Reinstall with `npm ci` and find out how it got there.',
  UNKNOWN: 'Some bodies could not be reanimated; run online or warm the npm cache (npm ci) and retry.',
} as const;

/** BiDi marks, embeddings, overrides and isolates, zero-width and line/paragraph separators, BOM: format characters that reorder or hide text. */
const FORMAT_CHARS = /[\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/** Control bytes as \xNN and format characters as \uNNNN: nothing that moves the cursor, ends a line or reorders text survives. */
export function visible(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`)
    .replace(FORMAT_CHARS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * Data from disk, the ledger or the registry is untrusted. Before it is
 * printed anywhere (terminal, CI log, markdown, MCP text):
 *  - control bytes are escaped (a stray package may name itself "\x1b[2J…"),
 *    and so are BiDi and other format characters (Trojan-Source spoofing);
 *  - it can never start a GitHub workflow command: a leading "::" becomes
 *    "\::" and "##[" becomes "##\[" (the runner reads both from any log line).
 */
export function clean(text: string): string {
  return visible(text)
    .replace(/^(\s*)::/, '$1\\::')
    .replace(/##\[/g, '##\\[');
}

function plural(n: number, noun: string, many = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : many}`;
}

/** ALIVE only when every examined body was verified; UNVERIFIED when some were not. */
export function headline(result: ScanResult): Headline {
  return result.verdict === 'ALIVE' && result.summary.unknown > 0 ? 'UNVERIFIED' : result.verdict;
}

/** "☠ MONSTER", coloured; padded to one column width unless `pad` is false. */
export function verdictLabel(verdict: Headline, style: Style, pad = true): string {
  const label = `${VERDICT_GLYPH[verdict]} ${verdict}`;
  const text = pad ? label.padEnd(9) : label;
  if (verdict === 'MONSTER') return style.bold(style.red(text));
  if (verdict === 'UNKNOWN' || verdict === 'UNVERIFIED') return style.bold(style.yellow(text));
  return style.green(text);
}

export function voteGlyph(vote: Vote, style: Style): string {
  const glyph = VOTE_GLYPH[vote];
  return vote === 'monster' ? style.red(glyph) : vote === 'alive' ? style.green(glyph) : style.dim(glyph);
}

function severityGlyph(severity: Severity, style: Style): string {
  const glyph = SEVERITY_GLYPH[severity];
  return severity === 'critical' ? style.red(glyph) : severity === 'warn' ? style.yellow(glyph) : style.dim(glyph);
}

function plainSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(2)}s`;
}

export function formatHeader(info: HeaderInfo, o: ReportOptions): string {
  const { style } = o;
  const mode = info.offline ? 'offline (npm cache only)' : 'online';
  return [
    `${style.magenta('⚰')}  ${style.bold('Dependency Guard')} ${info.version} · autopsy of ${clean(info.root)}`,
    style.dim(`   ledger ${clean(path.basename(info.lockfile))}${info.lockfileVersion === undefined ? '' : ` (v${info.lockfileVersion})`} · ${plural(info.total, 'body', 'bodies')} · ${mode}`),
  ].join('\n');
}

function identity(r: PatientResult, style: Style): string {
  return `${style.bold(clean(r.version === '' ? r.name : `${r.name}@${r.version}`))}  ${style.dim(clean(r.id))}`;
}

function shownFindings(organ: OrganReport, verbose: boolean | undefined): Finding[] {
  return organ.findings.filter((f) => f.severity !== 'info' || verbose === true);
}

function evidence(detail: string, style: Style): string[] {
  const lines = detail.split('\n').map(clean);
  const shown = lines.slice(0, EVIDENCE_LINES).map((line) => {
    const text = `         ${line}`;
    if (line.startsWith('+ ')) return style.red(text);
    return style.dim(text);
  });
  if (lines.length > EVIDENCE_LINES) shown.push(style.dim(`         … ${plural(lines.length - EVIDENCE_LINES, 'more line')}`));
  return shown;
}

function findingLines(f: Finding, style: Style, withEvidence: boolean): string[] {
  const code = f.severity === 'critical' ? style.bold(style.red(f.code)) : f.severity === 'warn' ? style.yellow(f.code) : style.dim(f.code);
  const head = `       ${severityGlyph(f.severity, style)} ${code} ${clean(f.message)}`;
  return [head, ...(f.detail && withEvidence ? evidence(f.detail, style) : [])];
}

/** Cells before an organ summary: "   ✓ " plus the organ column. */
const ORGAN_INDENT = 5 + ORGAN_COLUMN;

function organLine(organ: OrganReport, o: ReportOptions): string {
  const { style } = o;
  const full = clean(organ.summary);
  const summary = o.width === undefined ? full : truncate(full, Math.max(12, o.width - 1 - ORGAN_INDENT));
  return `   ${voteGlyph(organ.vote, style)} ${organ.organ.padEnd(ORGAN_COLUMN)}${organ.vote === 'monster' ? style.red(summary) : summary}`;
}

/** Warn findings: scars that do not condemn (Req 2.4 lists scarred ALIVE bodies). */
export function isScarred(r: PatientResult): boolean {
  return r.organs.some((o) => o.findings.some((f) => f.severity === 'warn'));
}

/** Req 2.3: verdict, identity, path, then each organ with its findings and evidence. */
export function formatBlock(r: PatientResult, o: ReportOptions): string {
  const { style } = o;
  const lines = [`${verdictLabel(r.verdict, style)}  ${identity(r, style)}`];
  if (r.reanimationError) {
    lines.push(style.dim(`   ↳ ${r.reanimationError.reason}: ${clean(r.reanimationError.message)}`));
  }
  for (const organ of r.organs) {
    lines.push(organLine(organ, o));
    for (const f of shownFindings(organ, o.verbose)) lines.push(...findingLines(f, style, o.evidence !== false));
  }
  return lines.join('\n');
}

/** An ALIVE body in one line; a scarred one names its first scar. */
export function formatAliveLine(r: PatientResult, o: ReportOptions): string {
  const { style } = o;
  const line = `${verdictLabel(r.verdict, style)}  ${identity(r, style)}`;
  const scarred = r.organs.filter((organ) => organ.findings.some((f) => f.severity === 'warn'));
  const [first] = scarred;
  if (!first) return line;
  const more = scarred.length > 1 ? ` (+${scarred.length - 1} more)` : '';
  return `${line}  ${style.yellow(`~ ${clean(first.summary)}${more}`)}`;
}

/** Block for MONSTER/UNKNOWN (and any body with findings to show under --verbose), else one line. */
export function formatPatient(r: PatientResult, o: ReportOptions): string {
  if (r.verdict !== 'ALIVE') return formatBlock(r, o);
  if (o.verbose && r.organs.some((organ) => organ.findings.length > 0)) return formatBlock(r, o);
  return formatAliveLine(r, o);
}

/** Req 2.4: list every ALIVE body when few were examined (or --all), else only scarred ones. */
export function listsEveryAlive(examined: number, o: ReportOptions): boolean {
  return o.all === true || examined <= ALIVE_LIST_LIMIT;
}

/** Is this patient printed in the report body (as a block or a line)? */
export function isListed(r: PatientResult, examined: number, o: ReportOptions): boolean {
  return r.verdict !== 'ALIVE' || isScarred(r) || listsEveryAlive(examined, o);
}

/** What follows the patients: unlisted ALIVE count and absent packages. */
export function formatTail(result: ScanResult, o: ReportOptions): string {
  const { style } = o;
  const lines: string[] = [];
  const examined = result.patients.length;
  const unlisted = result.patients.filter((r) => !isListed(r, examined, o)).length;
  if (unlisted > 0) {
    const more = unlisted < examined ? 'more ' : '';
    const hint = o.agent ? '' : o.verbose ? ' (--all lists them, with their info findings)' : ' (--all lists them)';
    lines.push(style.green(`✓ ${plural(unlisted, `${more}ALIVE body`, `${more}ALIVE bodies`)}, unscarred and not listed`) + style.dim(hint));
  }
  const missing = result.absent.filter((a) => a.reason === 'missing');
  if (missing.length > 0) {
    lines.push(style.yellow(`~ ${plural(missing.length, 'ledger package')} not installed (in the lockfile, absent from disk):`));
    for (const a of missing.slice(0, ABSENT_LIST_LIMIT)) lines.push(`     ${clean(`${a.name}@${a.version}`)}  ${style.dim(clean(a.id))}`);
    if (missing.length > ABSENT_LIST_LIMIT) lines.push(style.dim(`     … and ${missing.length - ABSENT_LIST_LIMIT} more`));
  }
  const skipped = result.absent.length - missing.length;
  if (skipped > 0 && o.verbose) {
    lines.push(style.dim(`· ${plural(skipped, 'optional/dev/peer package')} not installed, as npm intended`));
  }
  return lines.join('\n');
}

/**
 * The sentence that tells the reader what to do next. Warming the cache only
 * helps when every UNKNOWN body is a failed reanimation; a body that could not
 * be read from disk is UNKNOWN for another reason.
 */
export function nextStep(result: ScanResult, o: { agent?: boolean } = {}): string {
  if (result.verdict === 'MONSTER') {
    const monsters = result.patients.filter((p) => p.verdict === 'MONSTER');
    const condemnedBy = (organ: string): boolean => monsters.some((p) => p.organs.some((r) => r.organ === organ && r.findings.some((f) => f.severity === 'critical')));
    const crew = monsters.some((p) => p.organs.some((r) => r.organ !== 'advisories' && r.organ !== 'seal' && r.findings.some((f) => f.severity === 'critical')));
    if (condemnedBy('advisories')) {
      return `A known malicious release is installed. Remove it (or the dependency that pulls it in), reinstall, and rotate every secret this machine could reach.${crew ? ' Other bodies were also altered after publication: reinstall with `npm ci`.' : condemnedBy('seal') ? ' node_modules also changed since the seal: reinstall with `npm ci`.' : ''}`;
    }
    if (!crew && condemnedBy('seal')) return 'node_modules changed since the seal was made. Reinstall with `npm ci` and find out how it got there; reseal only after a trusted install.';
    return NEXT_STEP.MONSTER;
  }
  const unknown = result.patients.filter((p) => p.verdict === 'UNKNOWN');
  const reanimation = unknown.every((p) => p.reanimationError !== undefined);
  if (result.summary.examined === 0) return 'Nothing to examine: no installed package matches the ledger.';
  if (result.summary.alive === 0 && unknown.length > 0) {
    return reanimation
      ? `Nothing was verified: no true body could be reanimated${result.offline ? ' from the npm cache' : ''}. Run online or warm the npm cache (npm ci) and retry.`
      : 'Nothing was verified; read the UNKNOWN blocks above.';
  }
  if (result.verdict === 'UNKNOWN') return reanimation ? NEXT_STEP.UNKNOWN : 'Some bodies could not be verified; read the UNKNOWN blocks above.';
  if (unknown.length > 0) {
    const bodies = plural(unknown.length, 'body', 'bodies');
    const strict = o.agent ? 'set strict: true' : 'pass --strict';
    return reanimation
      ? `No monsters, but ${bodies} could not be reanimated: run online or warm the npm cache (npm ci) and retry, or ${strict} to fail on them.`
      : `No monsters, but ${bodies} could not be verified (UNKNOWN above); ${strict} to fail on them.`;
  }
  return NEXT_STEP.ALIVE;
}

/** One dim line per consultant the scan called in (`--against`, `--advisories`). */
export function formatConsults(result: ScanResult, o: ReportOptions): string[] {
  const { style } = o;
  const lines: string[] = [];
  if (result.seal) {
    const seal = result.seal;
    const day = /^\d{4}-\d{2}-\d{2}/.exec(seal.sealedAt)?.[0] ?? seal.sealedAt;
    const stale = seal.lockfileChanged ? style.yellow(' · lockfile changed since') : '';
    lines.push(`${style.dim(`⚱ seal ${clean(path.basename(seal.file))} of ${clean(day)} · ${plural(seal.packages, 'body', 'bodies')} · ${seal.digest.slice(0, 19)}…`)}${stale}`);
  }
  if (result.advisories) {
    const a = result.advisories;
    const found = a.malicious > 0 ? style.red(`${a.malicious} known malicious`) : '0 known malicious';
    const skipped = a.notLookedUp ? style.yellow(` · ${a.notLookedUp} not from the public registry, not looked up`) : '';
    lines.push(`${style.dim(`⚑ advisories OSV · ${plural(a.checked, 'release')} looked up ·`)} ${found}${skipped}`);
  }
  return lines;
}

/** Req 2.5: the rule, the verdict line and the next step. */
export function formatVerdict(result: ScanResult, o: ReportOptions): string {
  const { style } = o;
  const s = result.summary;
  const counts = `${s.monster} monster · ${s.alive} alive · ${s.unknown} unknown · ${s.examined} examined in ${plainSeconds(s.durationMs)}`;
  const line = `${style.bold('VERDICT')} ${verdictLabel(headline(result), style, false)} · ${counts}`;
  const consults = formatConsults(result, o);
  if (o.agent) return [line, ...consults, nextStep(result, o)].join('\n');
  const rule = '─'.repeat(o.width === undefined ? RULE_WIDTH : Math.max(1, Math.min(RULE_WIDTH, o.width - 1)));
  return [style.dim(rule), line, ...consults, nextStep(result, o)].join('\n');
}

/** Header, patients (blocks, then one-liners), tail and verdict, separated by blank lines. Plain text unless `o.style` says otherwise. */
export function formatReport(result: ScanResult, o: ReportOptions = { style: createStyle(false) }): string {
  const sections: string[] = [
    formatHeader(
      { version: result.tool.version, root: result.root, lockfile: result.lockfile, lockfileVersion: result.lockfileVersion, total: result.summary.examined, offline: result.offline },
      o,
    ),
  ];
  const examined = result.patients.length;
  let lines: string[] = [];
  for (const r of result.patients) {
    if (!isListed(r, examined, o)) continue;
    const text = formatPatient(r, o);
    if (text.includes('\n')) {
      if (lines.length > 0) sections.push(lines.join('\n'));
      lines = [];
      sections.push(text);
    } else {
      lines.push(text);
    }
  }
  if (lines.length > 0) sections.push(lines.join('\n'));
  const tail = formatTail(result, o);
  if (tail !== '') sections.push(tail);
  sections.push(formatVerdict(result, o));
  return `${sections.join('\n\n')}\n`;
}
