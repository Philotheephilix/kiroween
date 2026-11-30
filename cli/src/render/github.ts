import path from 'node:path';
import type { Finding, PatientResult, ScanResult } from '../types.js';
import { headline, nextStep, visible } from './report.js';
import type { Headline } from './report.js';

/**
 * The CI gate's voice in GitHub Actions (Requirement 4.1): workflow-command
 * annotations for critical findings, and a markdown autopsy for the job's
 * step summary. Pure functions of a ScanResult.
 */

export interface GithubOptions {
  /** $GITHUB_WORKSPACE: annotation paths are made relative to it when the scan root lies inside. */
  workspace?: string;
  /**
   * The scan root as it compares with `workspace` (default result.root). The
   * caller passes both with symlinks resolved, so a workspace reached through
   * a symlink still yields relative paths.
   */
  root?: string;
}

/** Most annotations GitHub shows per step; more are noise. */
const MAX_WARNINGS = 10;
const EVIDENCE_LINES = 12;
const MAX_SUMMARY_PATIENTS = 50;
/** UNKNOWN bodies listed in the step summary's table before the rest are counted. */
const MAX_UNKNOWN_ROWS = 25;

/** Workflow-command message escaping. */
function escapeData(s: string): string {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/** Workflow-command property escaping (also ":" and ","). */
function escapeProperty(s: string): string {
  return escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function command(kind: 'error' | 'warning', props: Record<string, string | undefined>, message: string): string {
  const list = Object.entries(props)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([k, v]) => `${k}=${escapeProperty(v)}`)
    .join(',');
  return `::${kind}${list ? ` ${list}` : ''}::${escapeData(message)}`;
}

/** `absolute` relative to the workspace (POSIX separators) when it lies inside, else undefined. */
function insideWorkspace(absolute: string, workspace: string | undefined): string | undefined {
  if (!workspace) return undefined;
  const relative = path.relative(workspace, absolute);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return undefined;
  return relative.split(path.sep).join('/');
}

/** One `::error` for a failure that stopped the scan (exit 2), so the run shows why. */
export function githubError(message: string): string {
  return command('error', { title: 'Dependency Guard' }, message);
}

function filePath(result: ScanResult, r: PatientResult, f: Finding, opts: GithubOptions): string | undefined {
  if (f.file === undefined) return undefined;
  const absolute = path.join(opts.root ?? result.root, ...r.id.split('/'), ...f.file.split('/'));
  const relative = insideWorkspace(absolute, opts.workspace);
  return relative !== undefined && relative !== '' ? relative : absolute.split(path.sep).join('/');
}

function withEvidence(message: string, detail: string | undefined): string {
  if (!detail) return message;
  const lines = detail.split('\n');
  const shown = lines.slice(0, EVIDENCE_LINES);
  if (lines.length > EVIDENCE_LINES) shown.push(`… ${lines.length - EVIDENCE_LINES} more lines`);
  return `${message}\n${shown.join('\n')}`;
}

/** `::error` per critical finding; every MONSTER is named even if no finding is critical; UNKNOWNs as warnings. */
export function githubAnnotations(result: ScanResult, opts: GithubOptions = {}): string[] {
  const out: string[] = [];
  for (const r of result.patients) {
    if (r.verdict !== 'MONSTER') continue;
    const who = `${r.name}@${r.version}`;
    const critical = r.organs.flatMap((o) => o.findings.filter((f) => f.severity === 'critical'));
    for (const f of critical) {
      out.push(command('error', { file: filePath(result, r, f, opts), title: `MONSTER ${who}: ${f.code}` }, withEvidence(`${r.id}: ${f.message}`, f.detail)));
    }
    if (critical.length === 0) {
      const condemning = r.organs.filter((o) => o.vote === 'monster').map((o) => `${o.organ}: ${o.summary}`);
      out.push(command('error', { title: `MONSTER ${who}` }, `${r.id} was condemned${condemning.length > 0 ? ` (${condemning.join('; ')})` : ''}`));
    }
  }
  const unknown = result.patients.filter((r) => r.verdict === 'UNKNOWN');
  for (const r of unknown.slice(0, MAX_WARNINGS)) {
    out.push(command('warning', { title: `UNKNOWN ${r.name}@${r.version}` }, `${r.id}: the true body could not be reanimated (${unknownReason(r)})`));
  }
  if (unknown.length > MAX_WARNINGS) {
    out.push(command('warning', { title: 'UNKNOWN bodies' }, `${unknown.length - MAX_WARNINGS} more bodies could not be reanimated; see the step summary`));
  }
  return out;
}

// ───────────────────────────── step summary ─────────────────────────────

/*
 * Untrusted text in markdown. visible() first: every control byte (a lone
 * "\r" ends a CommonMark line too), U+2028/U+2029 and BiDi controls become
 * visible escapes, so nothing can start a new markdown line or block.
 */

/** Text safe inside a markdown table cell or paragraph: markdown and HTML metacharacters escaped. */
function cell(s: string): string {
  return visible(s)
    .replace(/[\\`*[\]()!|]/g, '\\$&')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Text safe inside raw HTML (<summary>), where markdown escapes would show literally. */
function html(s: string): string {
  return visible(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Inline code that survives backticks in the content. */
function code(s: string): string {
  const text = visible(s);
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function codeBlock(raw: string): string {
  const text = raw.split('\n').map(visible).join('\n');
  const longest = Math.max(2, ...[...text.matchAll(/`{3,}/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const lines = text.split('\n');
  const diffy = lines.some((l) => l.startsWith('+ ') || l.startsWith('- '));
  return `${fence}${diffy ? 'diff' : 'text'}\n${text}\n${fence}`;
}

const VERDICT_TEXT: Record<Headline, string> = { MONSTER: '☠ MONSTER', UNKNOWN: '? UNKNOWN', UNVERIFIED: '? UNVERIFIED', ALIVE: '✓ ALIVE' };
const VOTE_TEXT = { monster: '✗ monster', alive: '✓ alive', abstain: '· abstain' } as const;

function patientSection(r: PatientResult): string {
  const parts = [`### ${VERDICT_TEXT[r.verdict]} ${code(`${r.name}@${r.version}`)}`, '', `${code(r.id)}`, ''];
  if (r.reanimationError) parts.push(`Reanimation failed (${r.reanimationError.reason}): ${cell(r.reanimationError.message)}`, '');
  parts.push('| Organ | Vote | Summary |', '|---|---|---|');
  for (const o of r.organs) parts.push(`| ${o.organ} | ${VOTE_TEXT[o.vote]} | ${cell(o.summary)} |`);
  parts.push('');
  for (const f of r.organs.flatMap((o) => o.findings).filter((f) => f.severity !== 'info')) {
    const marker = f.severity === 'critical' ? '✗' : '~';
    parts.push(`<details${f.severity === 'critical' ? ' open' : ''}><summary>${marker} <code>${html(f.code)}</code> ${html(f.message)}</summary>`, '');
    if (f.detail) parts.push(codeBlock(f.detail.split('\n').slice(0, EVIDENCE_LINES).join('\n')), '');
    parts.push('</details>', '');
  }
  return parts.join('\n');
}

/** Why an UNKNOWN body could not be verified, in one line. */
function unknownReason(r: PatientResult): string {
  if (r.reanimationError) return `${r.reanimationError.reason}: ${r.reanimationError.message}`;
  return r.organs.find((o) => o.organ === 'byte-diff')?.summary ?? 'not examined';
}

/** UNKNOWN bodies as one compact table: they share a cause far more often than not. */
function unknownTable(unknown: readonly PatientResult[]): string[] {
  if (unknown.length === 0) return [];
  const lines = [`### ? ${unknown.length} UNKNOWN ${unknown.length === 1 ? 'body' : 'bodies'}`, '', '| Package | Install path | Why it could not be verified |', '|---|---|---|'];
  // In a table, a pipe ends the cell even inside a code span unless escaped.
  const span = (s: string): string => code(s).replace(/\|/g, '\\|');
  for (const r of unknown.slice(0, MAX_UNKNOWN_ROWS)) lines.push(`| ${span(`${r.name}@${r.version}`)} | ${span(r.id)} | ${cell(unknownReason(r))} |`);
  if (unknown.length > MAX_UNKNOWN_ROWS) lines.push('', `+${unknown.length - MAX_UNKNOWN_ROWS} more; run \`depguard --json\` for all of them.`);
  lines.push('');
  return lines;
}

/** One line per consultant the scan called in (seal, advisories), then a blank line. */
function consultLines(result: ScanResult): string[] {
  const lines: string[] = [];
  if (result.seal) {
    const day = /^\d{4}-\d{2}-\d{2}/.exec(result.seal.sealedAt)?.[0] ?? result.seal.sealedAt;
    lines.push(`⚱ Held to the seal ${code(path.basename(result.seal.file))} of ${cell(day)} (${result.seal.packages} bodies, ${code(result.seal.digest)})${result.seal.lockfileChanged ? '; the lockfile changed since' : ''}.`);
  }
  if (result.advisories) {
    const skipped = result.advisories.notLookedUp ? ` ${result.advisories.notLookedUp} not from the public registry, not looked up.` : '';
    lines.push(`⚑ Looked up ${result.advisories.checked} releases in the OSV malware advisories: ${result.advisories.malicious} known malicious.${skipped}`);
  }
  return lines.flatMap((line) => [line, '']);
}

/** Markdown for $GITHUB_STEP_SUMMARY: counts, every MONSTER in detail, then the UNKNOWN bodies in one table. */
export function githubStepSummary(result: ScanResult, opts: GithubOptions = {}): string {
  const s = result.summary;
  const where = insideWorkspace(opts.root ?? result.root, opts.workspace);
  const shown = where === undefined ? result.root : where === '' ? '.' : where;
  const lines = [
    `## ⚰ Dependency Guard: ${VERDICT_TEXT[headline(result)]}`,
    '',
    `Autopsy of ${code(shown)} (${code(path.basename(result.lockfile))}, ${result.offline ? 'offline' : 'online'}): ${s.examined} examined in ${(s.durationMs / 1000).toFixed(2)}s · Dependency Guard ${cell(result.tool.version)}.`,
    '',
    '| ☠ monster | ? unknown | ✓ alive |',
    '|---:|---:|---:|',
    `| ${s.monster} | ${s.unknown} | ${s.alive} |`,
    '',
    ...consultLines(result),
    `**${nextStep(result)}**`,
    '',
  ];
  const monsters = result.patients.filter((r) => r.verdict === 'MONSTER');
  for (const r of monsters.slice(0, MAX_SUMMARY_PATIENTS)) lines.push(patientSection(r));
  if (monsters.length > MAX_SUMMARY_PATIENTS) lines.push(`+${monsters.length - MAX_SUMMARY_PATIENTS} more MONSTER bodies; run \`depguard --json\` for all of them.`, '');
  lines.push(...unknownTable(result.patients.filter((r) => r.verdict === 'UNKNOWN')));
  return `${lines.join('\n')}\n`;
}
