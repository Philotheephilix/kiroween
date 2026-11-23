/**
 * The replay of a recorded run, as pure functions: which lines are on screen
 * at each step, how long each step waits, and what the organ lights show.
 * Terminal.tsx only schedules steps and draws them.
 */
import { stripAnsi } from './ansi.ts';

export interface DemoLine {
  kind: 'cmd' | 'out';
  /** A command (without its "$ " prompt) or one output line, SGR codes included. */
  text: string;
}

export const ORGAN_KEYS = ['byte-diff', 'script-sniffer', 'provenance', 'graph-drift'] as const;
export type OrganKey = (typeof ORGAN_KEYS)[number];

/** The short names the CLI's live view uses for the four organ lights. */
export const ORGAN_LABELS: Record<OrganKey, string> = {
  'byte-diff': 'bytes',
  'script-sniffer': 'scripts',
  provenance: 'provenance',
  'graph-drift': 'graph',
};

export type Lamp = 'idle' | 'pending' | 'alive' | 'monster' | 'abstain';
export type Verdict = 'ALIVE' | 'MONSTER' | 'UNKNOWN';

export interface LampState {
  lamp: Lamp;
  /** Increments every time this lamp is set, so the view can replay its "pop". */
  beat: number;
}

export interface Lights {
  /** name@version of the patient on the table. */
  patient: string | null;
  patientVerdict: Verdict | null;
  organs: Record<OrganKey, LampState>;
  /** Verdict of the last finished scan. */
  verdict: Verdict | null;
  /** Between a scan command and its VERDICT line. */
  scanning: boolean;
}

const SCAN_COMMAND = /\b(?:dependency-guard|depguard)\b.*\bscan\b/;
const PATIENT_LINE = /^[✓☠?] (ALIVE|MONSTER|UNKNOWN)\s+(\S+)/;
const ORGAN_LINE = /^\s+([✓✗·])\s+(byte-diff|script-sniffer|provenance|graph-drift)\b/;
const VERDICT_LINE = /^VERDICT\s+[✓☠?]\s+(ALIVE|MONSTER|UNKNOWN)\b/;
const MARK_LAMP: Record<string, Lamp> = { '✓': 'alive', '✗': 'monster', '·': 'abstain' };

export function isScanCommand(line: DemoLine): boolean {
  return line.kind === 'cmd' && SCAN_COMMAND.test(line.text);
}

function allOrgans(previous: Lights['organs'] | undefined, lamp: Lamp): Lights['organs'] {
  const organs = {} as Lights['organs'];
  for (const key of ORGAN_KEYS) organs[key] = { lamp, beat: (previous?.[key].beat ?? 0) + 1 };
  return organs;
}

export function initialLights(): Lights {
  const organs = {} as Lights['organs'];
  for (const key of ORGAN_KEYS) organs[key] = { lamp: 'idle', beat: 0 };
  return { patient: null, patientVerdict: null, organs, verdict: null, scanning: false };
}

/** The lights after one more line arrives. */
export function nextLights(state: Lights, line: DemoLine): Lights {
  if (isScanCommand(line)) {
    return { patient: null, patientVerdict: null, organs: allOrgans(state.organs, 'pending'), verdict: null, scanning: true };
  }
  if (line.kind !== 'out' || !state.scanning) return state;
  const text = stripAnsi(line.text);

  const verdict = VERDICT_LINE.exec(text);
  if (verdict) return { ...state, verdict: verdict[1] as Verdict, scanning: false };

  const patient = PATIENT_LINE.exec(text);
  if (patient) {
    const patientVerdict = patient[1] as Verdict;
    // An ALIVE one-liner means no organ condemned the body; MONSTER/UNKNOWN blocks list each organ next.
    const lamp: Lamp = patientVerdict === 'ALIVE' ? 'alive' : 'pending';
    return { ...state, patient: patient[2] ?? null, patientVerdict, organs: allOrgans(state.organs, lamp) };
  }

  const organ = ORGAN_LINE.exec(text);
  if (organ) {
    const key = organ[2] as OrganKey;
    const lamp = MARK_LAMP[organ[1] ?? ''] ?? 'pending';
    return { ...state, organs: { ...state.organs, [key]: { lamp, beat: state.organs[key].beat + 1 } } };
  }
  return state;
}

/** The lights once the first `count` lines are on screen. */
export function lightsAfter(lines: readonly DemoLine[], count: number): Lights {
  let state = initialLights();
  for (const line of lines.slice(0, count)) state = nextLights(state, line);
  return state;
}

// ───────────────────────────── timeline ─────────────────────────────

/** A frame: lines[0, line) are on screen, plus the first `typed` characters of lines[line] when it is a command. */
export interface Cursor {
  line: number;
  typed: number;
}

export const START: Cursor = { line: 0, typed: 0 };

export function endOf(lines: readonly DemoLine[]): Cursor {
  return { line: lines.length, typed: 0 };
}

export function isEnd(lines: readonly DemoLine[], cursor: Cursor): boolean {
  return cursor.line >= lines.length;
}

/** Milliseconds to type one character: steady, with a deterministic wobble. */
export function keystrokeDelay(text: string, index: number): number {
  const ch = text.charCodeAt(index) || 0;
  const wobble = ((ch * 7 + index * 13) % 5) * 7;
  return 20 + wobble + (text[index] === ' ' ? 24 : 0);
}

/** Milliseconds before output line `index` appears. */
export function outputDelay(lines: readonly DemoLine[], index: number): number {
  const line = lines[index];
  const previous = lines[index - 1];
  if (!line) return 0;
  if (previous && isScanCommand(previous)) return 950; // the autopsy itself
  if (previous?.kind === 'cmd') return 260;
  const text = stripAnsi(line.text);
  if (text.startsWith('# ')) return index === 0 ? 400 : 850;
  if (text === '') return 90;
  if (VERDICT_LINE.test(text)) return 520;
  if (ORGAN_LINE.test(text)) return 300;
  if (PATIENT_LINE.test(text)) return 240;
  return 80;
}

/** The next frame and how long to wait before showing it; null at the end. */
export function advance(lines: readonly DemoLine[], cursor: Cursor): { next: Cursor; delay: number } | null {
  const line = lines[cursor.line];
  if (!line) return null;
  if (line.kind === 'out') return { next: { line: cursor.line + 1, typed: 0 }, delay: outputDelay(lines, cursor.line) };
  if (cursor.typed < line.text.length) {
    const think = cursor.typed === 0 ? (lines[cursor.line - 1]?.kind === 'cmd' ? 360 : 560) : 0;
    return { next: { line: cursor.line, typed: cursor.typed + 1 }, delay: think + keystrokeDelay(line.text, cursor.typed) };
  }
  return { next: { line: cursor.line + 1, typed: 0 }, delay: 240 };
}

/** Total replay time, for tests and for sanity. */
export function totalDuration(lines: readonly DemoLine[]): number {
  let total = 0;
  for (let step = advance(lines, START); step; step = advance(lines, step.next)) total += step.delay;
  return total;
}
