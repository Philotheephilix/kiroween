/**
 * ANSI styling, nothing more. Colour is decided once per stream and passed
 * around as a Style, so a disabled style never emits a single ESC byte.
 */

export interface Style {
  readonly enabled: boolean;
  red(s: string): string;
  green(s: string): string;
  yellow(s: string): string;
  dim(s: string): string;
  bold(s: string): string;
  cyan(s: string): string;
  magenta(s: string): string;
}

const ESC = '\x1b[';

function wrap(open: number, close: number): (s: string) => string {
  return (s) => (s === '' ? s : `${ESC}${open}m${s}${ESC}${close}m`);
}

const identity = (s: string): string => s;

export function createStyle(enabled: boolean): Style {
  if (!enabled) {
    return { enabled, red: identity, green: identity, yellow: identity, dim: identity, bold: identity, cyan: identity, magenta: identity };
  }
  return {
    enabled,
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    dim: wrap(2, 22),
    bold: wrap(1, 22),
    cyan: wrap(36, 39),
    magenta: wrap(35, 39),
  };
}

/**
 * Colour on or off for one stream: `--no-color` (flag false) wins, then
 * NO_COLOR (any non-empty value), then FORCE_COLOR (0/false disable), then
 * whether the stream is a terminal (and not TERM=dumb).
 */
export function colorEnabled(stream: { isTTY?: boolean }, flag?: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  if (flag === false) return false;
  if (env['NO_COLOR'] !== undefined && env['NO_COLOR'] !== '') return false;
  const force = env['FORCE_COLOR'];
  if (force !== undefined) return force !== '0' && force.toLowerCase() !== 'false';
  return stream.isTTY === true && env['TERM'] !== 'dumb';
}

// CSI sequences (colours, cursor moves, erases) and OSC sequences (titles, links).
const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI_PATTERN, '');
}

/**
 * Terminal cell width of plain text: one cell per code point, except
 * combining marks and zero-width characters. Every glyph this tool prints
 * (☠ ✓ ✗ ◌ ▰ ▱ ─) is one cell wide.
 */
export function visibleWidth(s: string): number {
  let width = 0;
  for (const ch of stripAnsi(s)) {
    const cp = ch.codePointAt(0) ?? 0;
    if ((cp >= 0x300 && cp <= 0x36f) || cp === 0x200b || cp === 0x200d || cp === 0xfe0f) continue;
    width += 1;
  }
  return width;
}

/** Cuts plain text to at most `max` cells, ending in "…" when cut. */
export function truncate(s: string, max: number): string {
  if (max <= 0) return '';
  const chars = [...s];
  if (chars.length <= max) return s;
  return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}
