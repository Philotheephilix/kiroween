/**
 * SGR (Select Graphic Rendition) colour codes → styled text segments, so the
 * recorded terminal run can be drawn with spans. Pure; no DOM.
 *
 * Supported: reset (0), bold (1), dim (2), italic (3), underline (4) and their
 * resets (22, 23, 24), the 8 + 8 named foregrounds (30–37, 90–97), 256-colour
 * and truecolour foregrounds (38;5;n, 38;2;r;g;b) and the default (39).
 * Backgrounds and every other escape sequence are dropped.
 */

export type NamedColour =
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | 'bright-black'
  | 'bright-red'
  | 'bright-green'
  | 'bright-yellow'
  | 'bright-blue'
  | 'bright-magenta'
  | 'bright-cyan'
  | 'bright-white';

export interface SgrStyle {
  /** A named colour, or "#rrggbb" for 256-colour/truecolour codes. */
  fg?: NamedColour | `#${string}`;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export interface Segment {
  text: string;
  style: SgrStyle;
}

const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const;

// CSI sequences (any final byte) and OSC sequences (BEL or ST terminated).
const ESCAPES = /\u001b\[([0-?]*)[ -/]*([@-~])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b/g;

export function stripAnsi(input: string): string {
  return input.replace(ESCAPES, '');
}

function hex(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, '0');
}

/** xterm 256-colour palette entry n (16–255) as #rrggbb. */
function palette256(n: number): `#${string}` {
  if (n >= 232) {
    const level = 8 + (n - 232) * 10;
    return `#${hex(level)}${hex(level)}${hex(level)}`;
  }
  const cube = n - 16;
  const level = (v: number) => (v === 0 ? 0 : 55 + v * 40);
  return `#${hex(level(Math.floor(cube / 36)))}${hex(level(Math.floor(cube / 6) % 6))}${hex(level(cube % 6))}`;
}

function named(index: number, bright: boolean): NamedColour {
  const name = NAMES[index] ?? 'white';
  return bright ? `bright-${name}` : name;
}

/** Applies one SGR parameter list to a style; returns the new style. */
export function applySgr(style: SgrStyle, params: string): SgrStyle {
  const codes = params === '' ? [0] : params.split(';').map((p) => (p === '' ? 0 : Number.parseInt(p, 10)));
  let next: SgrStyle = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i] ?? 0;
    if (Number.isNaN(code)) continue;
    if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 22) {
      delete next.bold;
      delete next.dim;
    } else if (code === 23) delete next.italic;
    else if (code === 24) delete next.underline;
    else if (code >= 30 && code <= 37) next.fg = named(code - 30, false);
    else if (code >= 90 && code <= 97) next.fg = named(code - 90, true);
    else if (code === 39) delete next.fg;
    else if (code === 38 || code === 48) {
      // Extended colour: 5;n or 2;r;g;b. Backgrounds (48) are consumed and ignored.
      const mode = codes[i + 1];
      if (mode === 5) {
        const n = codes[i + 2] ?? 0;
        if (code === 38) next.fg = n < 16 ? named(n % 8, n >= 8) : palette256(n);
        i += 2;
      } else if (mode === 2) {
        if (code === 38) next.fg = `#${hex(codes[i + 2] ?? 0)}${hex(codes[i + 3] ?? 0)}${hex(codes[i + 4] ?? 0)}`;
        i += 4;
      }
    }
  }
  return next;
}

function sameStyle(a: SgrStyle, b: SgrStyle): boolean {
  return a.fg === b.fg && !a.bold === !b.bold && !a.dim === !b.dim && !a.italic === !b.italic && !a.underline === !b.underline;
}

/** One line (or any text) → segments with their styles. Adjacent equal styles merge; empty text is skipped. */
export function parseAnsi(input: string): Segment[] {
  const segments: Segment[] = [];
  let style: SgrStyle = {};
  let last = 0;
  const push = (text: string) => {
    if (text === '') return;
    const previous = segments.at(-1);
    if (previous && sameStyle(previous.style, style)) previous.text += text;
    else segments.push({ text, style });
  };
  for (const match of input.matchAll(ESCAPES)) {
    push(input.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[2] === 'm') style = applySgr(style, match[1] ?? '');
  }
  push(input.slice(last));
  return segments;
}

/** CSS classes for a style (named colours); hex colours are applied inline by the caller. */
export function styleClasses(style: SgrStyle): string {
  const classes: string[] = [];
  if (style.fg && !style.fg.startsWith('#')) classes.push(`sgr-${style.fg}`);
  if (style.bold) classes.push('sgr-bold');
  if (style.dim) classes.push('sgr-dim');
  if (style.italic) classes.push('sgr-italic');
  if (style.underline) classes.push('sgr-underline');
  return classes.join(' ');
}
