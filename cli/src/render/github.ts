import path from 'node:path';
import type { Finding, PatientResult, ScanResult } from '../types.js';
import { nextStep } from './report.js';

/**
 * The CI gate's voice in GitHub Actions (Requirement 4.1): workflow-command
 * annotations for critical findings, and a markdown autopsy for the job's
 * step summary. Pure functions of a ScanResult.
 */

export interface GithubOptions {
  /** $GITHUB_WORKSPACE: annotation paths are made relative to it when the scan root lies inside. */
  workspace?: string;
}

/** Most annotations GitHub shows per step; more are noise. */
const MAX_WARNINGS = 10;
const EVIDENCE_LINES = 12;
const MAX_SUMMARY_PATIENTS = 50;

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

function filePath(result: ScanResult, r: PatientResult, f: Finding, workspace: string | undefined): string | undefined {
  if (f.file === undefined) return undefined;
  const absolute = path.join(result.root, ...r.id.split('/'), ...f.file.split('/'));
  if (workspace) {
    const relative = path.relative(workspace, absolute);
    if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative.split(path.sep).join('/');
  }
  return absolute.split(path.sep).join('/');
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
      out.push(command('error', { file: filePath(result, r, f, opts.workspace), title: `MONSTER ${who}: ${f.code}` }, withEvidence(`${r.id}: ${f.message}`, f.detail)));
    }
    if (critical.length === 0) {
      const condemning = r.organs.filter((o) => o.vote === 'monster').map((o) => `${o.organ}: ${o.summary}`);
      out.push(command('error', { title: `MONSTER ${who}` }, `${r.id} was condemned${condemning.length > 0 ? ` (${condemning.join('; ')})` : ''}`));
    }
  }
  const unknown = result.patients.filter((r) => r.verdict === 'UNKNOWN');
  for (const r of unknown.slice(0, MAX_WARNINGS)) {
    const why = r.reanimationError ? `${r.reanimationError.reason}: ${r.reanimationError.message}` : (r.organs.find((o) => o.organ === 'byte-diff')?.summary ?? 'not examined');
    out.push(command('warning', { title: `UNKNOWN ${r.name}@${r.version}` }, `${r.id}: the true body could not be reanimated (${why})`));
  }
  if (unknown.length > MAX_WARNINGS) {
    out.push(command('warning', { title: 'UNKNOWN bodies' }, `${unknown.length - MAX_WARNINGS} more bodies could not be reanimated; see the step summary`));
  }
  return out;
}

// ───────────────────────────── step summary ─────────────────────────────

/** Text safe inside a markdown table cell. */
function cell(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Inline code that survives backticks in the content. */
function code(s: string): string {
  const longest = Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s.replace(/\r?\n/g, ' ')}${pad}${fence}`;
}

function codeBlock(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`{3,}/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const lines = text.split('\n');
  const diffy = lines.some((l) => l.startsWith('+ ') || l.startsWith('- '));
  return `${fence}${diffy ? 'diff' : 'text'}\n${text}\n${fence}`;
}

const VERDICT_TEXT = { MONSTER: '☠ MONSTER', UNKNOWN: '? UNKNOWN', ALIVE: '✓ ALIVE' } as const;
const VOTE_TEXT = { monster: '✗ monster', alive: '✓ alive', abstain: '· abstain' } as const;

function patientSection(r: PatientResult): string {
  const parts = [`### ${VERDICT_TEXT[r.verdict]} ${code(`${r.name}@${r.version}`)}`, '', `${code(r.id)}`, ''];
  if (r.reanimationError) parts.push(`Reanimation failed (${r.reanimationError.reason}): ${cell(r.reanimationError.message)}`, '');
  parts.push('| Organ | Vote | Summary |', '|---|---|---|');
  for (const o of r.organs) parts.push(`| ${o.organ} | ${VOTE_TEXT[o.vote]} | ${cell(o.summary)} |`);
  parts.push('');
  for (const f of r.organs.flatMap((o) => o.findings).filter((f) => f.severity !== 'info')) {
    const marker = f.severity === 'critical' ? '✗' : '~';
    parts.push(`<details${f.severity === 'critical' ? ' open' : ''}><summary>${marker} <code>${cell(f.code)}</code> ${cell(f.message)}</summary>`, '');
    if (f.detail) parts.push(codeBlock(f.detail.split('\n').slice(0, EVIDENCE_LINES).join('\n')), '');
    parts.push('</details>', '');
  }
  return parts.join('\n');
}

/** Markdown for $GITHUB_STEP_SUMMARY: counts, then every MONSTER and UNKNOWN body in detail. */
export function githubStepSummary(result: ScanResult): string {
  const s = result.summary;
  const lines = [
    `## ⚰ Dependency Guard: ${VERDICT_TEXT[result.verdict]}`,
    '',
    `Autopsy of ${code(result.root)} (${code(path.basename(result.lockfile))}, ${result.offline ? 'offline' : 'online'}): ${s.examined} examined in ${(s.durationMs / 1000).toFixed(2)}s.`,
    '',
    '| ☠ monster | ? unknown | ✓ alive |',
    '|---:|---:|---:|',
    `| ${s.monster} | ${s.unknown} | ${s.alive} |`,
    '',
    `**${cell(nextStep(result))}**`,
    '',
  ];
  const flagged = result.patients.filter((r) => r.verdict !== 'ALIVE');
  for (const r of flagged.slice(0, MAX_SUMMARY_PATIENTS)) lines.push(patientSection(r));
  if (flagged.length > MAX_SUMMARY_PATIENTS) lines.push(`… and ${flagged.length - MAX_SUMMARY_PATIENTS} more; run \`depguard --json\` for all of them.`, '');
  return `${lines.join('\n')}\n`;
}
