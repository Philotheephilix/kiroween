import type { ExaminerId, OrganId, ScanEvent, Vote } from '../types.js';
import { ORGANS } from '../types.js';
import { truncate } from './ansi.js';
import type { Style } from './ansi.js';
import { clean, formatHeader, formatPatient, isListed, voteGlyph } from './report.js';
import type { ReportOptions } from './report.js';

/**
 * The live autopsy (Requirement 2.1): a header, then a small region redrawn
 * in place, a progress bar and up to six patients "on the table" whose organ
 * lights turn from ◌ to ✓/✗/· as each organ reports. Finished blocks are
 * printed above the region. Redraws are throttled; every byte goes through
 * one write() so nothing interleaves; stop() clears the region and restores
 * the cursor.
 */

export interface LiveStream {
  write(chunk: string): boolean;
  columns?: number;
}

export interface LiveOptions extends ReportOptions {
  version: string;
  offline: boolean;
  /** Minimum milliseconds between redraws (default 50). */
  throttleMs?: number;
}

export interface LiveView {
  onEvent(event: ScanEvent): void;
  /** Clears the region and shows the cursor again. Idempotent. */
  stop(): void;
}

export const TABLE_ROWS = 6;
const BAR_WIDTH = 24;
const NAME_WIDTH = 32;
const LABELS: Record<OrganId, string> = { 'byte-diff': 'bytes', 'script-sniffer': 'scripts', provenance: 'provenance', 'graph-drift': 'graph' };
/** "bytes ✓  scripts ◌  provenance ◌  graph ◌" */
const LIGHTS_WIDTH = ORGANS.reduce((n, organ) => n + LABELS[organ].length + 2, 0) + 2 * (ORGANS.length - 1);

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';

interface OnTable {
  label: string;
  lights: Map<ExaminerId, Vote>;
}

function light(vote: Vote | undefined, style: Style): string {
  return vote === undefined ? style.dim('◌') : voteGlyph(vote, style);
}

export function progressBar(done: number, total: number, width: number): string {
  const filled = total === 0 ? width : Math.min(width, Math.floor((done / total) * width));
  return '▰'.repeat(filled) + '▱'.repeat(width - filled);
}

export function createLiveView(stream: LiveStream, o: LiveOptions): LiveView {
  const { style } = o;
  const throttleMs = o.throttleMs ?? 50;
  const table = new Map<string, OnTable>();
  let total = 0;
  let done = 0;
  let monsters = 0;
  let unknowns = 0;
  let started = false;
  let stopped = false;
  /** Lines of the region currently on screen (the cursor sits just below them). */
  let drawn = 0;
  let timer: NodeJS.Timeout | undefined;
  /** Did the last thing printed above the region end in a one-line patient (no blank line yet)? */
  let afterLine = false;

  /** Usable cells per line; a terminal that reports no size (0) is taken as 80 wide. */
  const columns = (): number => Math.max(20, (stream.columns !== undefined && stream.columns > 0 ? stream.columns : 80) - 1);
  // Up to the region's first line, erase all of it (ESC[2K: a "^C" echo or a stray
  // keystroke may have moved the cursor off column 0), then everything below.
  // No carriage return: the only bytes that move the cursor are CSI A/J/K.
  const clearRegion = (): string => (drawn > 0 ? `\x1b[${drawn}A\x1b[2K\x1b[0J` : '');

  const row = (entry: OnTable, width: number): string => {
    if (width < 4 + 12 + LIGHTS_WIDTH) {
      const name = truncate(entry.label, Math.max(4, width - 2 - 2 - 2 * ORGANS.length));
      return `  ${name}  ${ORGANS.map((organ) => light(entry.lights.get(organ), style)).join(' ')}`;
    }
    const name = truncate(entry.label, Math.min(NAME_WIDTH, width - 4 - LIGHTS_WIDTH)).padEnd(Math.min(NAME_WIDTH, width - 4 - LIGHTS_WIDTH));
    const lights = ORGANS.map((organ) => `${style.dim(LABELS[organ])} ${light(entry.lights.get(organ), style)}`).join('  ');
    return `  ${name}  ${lights}`;
  };

  const region = (): string[] => {
    const width = columns();
    const barWidth = Math.max(4, Math.min(BAR_WIDTH, width - 32));
    const counts = `${done}/${total} · ${monsters > 0 ? style.red(`☠ ${monsters}`) : `☠ ${monsters}`} · ${unknowns > 0 ? style.yellow(`? ${unknowns}`) : `? ${unknowns}`}`;
    const lines = [`${style.magenta(progressBar(done, total, barWidth))} ${counts}`];
    if (done === 0 && table.size === 0 && total > 0) {
      lines.push(style.dim(truncate(`  exhuming ${total} ${total === 1 ? 'body' : 'bodies'} from node_modules…`, width)));
    }
    let shown = 0;
    for (const entry of table.values()) {
      if (shown++ === TABLE_ROWS) break;
      lines.push(row(entry, width));
    }
    if (table.size > TABLE_ROWS) lines.push(style.dim(`  … and ${table.size - TABLE_ROWS} more on the table`));
    return lines;
  };

  const draw = (): void => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (stopped || !started) return;
    const lines = region();
    stream.write(`${clearRegion()}${lines.join('\n')}\n`);
    drawn = lines.length;
  };

  const schedule = (): void => {
    if (timer || stopped) return;
    timer = setTimeout(draw, throttleMs);
    timer.unref?.();
  };

  /** Clear the region, print above it, redraw at once: one write, never interleaved. */
  const printAbove = (text: string, block: boolean): void => {
    let out = clearRegion();
    drawn = 0;
    if (block && afterLine) out += '\n';
    out += `${text}\n${block ? '\n' : ''}`;
    afterLine = !block;
    stream.write(out);
    draw();
  };

  return {
    onEvent(event: ScanEvent): void {
      if (stopped) return;
      switch (event.type) {
        case 'start':
          // Nothing to examine: print nothing, so the caller can report it (or refuse it) in plain text.
          if (event.total === 0) return;
          total = event.total;
          started = true;
          stream.write(
            `${HIDE_CURSOR}${formatHeader({ version: o.version, root: event.root, lockfile: event.lockfile, total, offline: o.offline }, o)}\n\n`,
          );
          draw();
          return;
        case 'patient-start':
          table.set(event.id, { label: clean(`${event.name}@${event.version}`), lights: new Map() });
          schedule();
          return;
        case 'organ-done':
          table.get(event.id)?.lights.set(event.report.organ, event.report.vote);
          schedule();
          return;
        case 'patient-done': {
          const r = event.result;
          table.delete(r.id);
          done++;
          if (r.verdict === 'MONSTER') monsters++;
          if (r.verdict === 'UNKNOWN') unknowns++;
          if (isListed(r, total, o)) {
            const text = formatPatient(r, o);
            printAbove(text, text.includes('\n'));
          } else {
            schedule();
          }
          return;
        }
        case 'done':
          draw();
          return;
      }
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      stream.write(`${clearRegion()}${afterLine ? '\n' : ''}${started ? SHOW_CURSOR : ''}`);
      drawn = 0;
    },
  };
}
