/**
 * Hand-drawn stand-ins for the CLI's report glyphs (✓ ✗ ☠ ⚰). Web fonts rarely
 * carry them, and system fallbacks turn ☠ into a colour emoji, so the terminal
 * draws them as 1ch-wide inline SVGs in the current text colour. The real
 * character stays in the DOM (transparent) so copied text is unchanged.
 */
import type { ReactNode } from 'react';

const PATHS: Record<string, ReactNode> = {
  '✓': <path d="M2.6 8.7c1.5 1 2.7 2.4 3.7 4C8 8.9 10.3 5.7 13.5 3.1" />,
  '✗': <path d="M3.4 3.5c3.1 3 6.3 6.2 9.3 9.3M12.7 3.3C9.8 6.4 6.7 9.4 3.5 12.6" />,
  '☠': (
    <path
      fill="currentColor"
      stroke="none"
      fillRule="evenodd"
      d="M8 1.5c-3.6 0-5.7 2.5-5.7 5.5 0 1.8.8 3 2 3.7v1.9c0 .8.7 1.4 1.5 1.4h4.4c.8 0 1.5-.6 1.5-1.4v-1.9c1.2-.7 2-1.9 2-3.7 0-3-2.1-5.5-5.7-5.5ZM4.2 7.3a1.55 1.55 0 1 0 3.1 0 1.55 1.55 0 1 0-3.1 0Zm4.5 0a1.55 1.55 0 1 0 3.1 0 1.55 1.55 0 1 0-3.1 0ZM8 9.1l-.8 1.5h1.6ZM6.6 12.2h.8V14h-.8Zm2 0h.8V14h-.8Z"
    />
  ),
  '⚰': <path d="M5.7 1.4h4.6l2.2 3.4-2 9.8H5.5l-2-9.8ZM8 4.2v6M6.3 6.1h3.4" />,
};

export const GLYPH_CHARS = Object.keys(PATHS);
const SPLIT = new RegExp(`([${GLYPH_CHARS.join('')}])`, 'u');

export function Glyph({ char }: { char: string }) {
  const path = PATHS[char];
  if (!path) return <>{char}</>;
  return (
    <span className="glyph">
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {path}
      </svg>
      <span className="glyph-char">{char}</span>
    </span>
  );
}

/** Text with every known glyph swapped for its drawing. */
export function withGlyphs(text: string): ReactNode[] {
  return text.split(SPLIT).map((part, i) => (i % 2 === 1 ? <Glyph key={i} char={part} /> : part)).filter((part) => part !== '');
}
