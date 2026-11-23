/**
 * One line of terminal output: SGR colours become classed spans, report
 * glyphs become drawings, indentation becomes a hanging indent (wrapped text
 * lines up under its first character) and a full-width rule stays one line.
 * Shared by the replay terminal and the evidence excerpts.
 */
import type { CSSProperties } from 'react';
import { parseAnsi, stripAnsi, styleClasses } from '../ansi.ts';
import { withGlyphs } from './glyphs.tsx';

export function TermLine({ text }: { text: string }) {
  const plain = stripAnsi(text);
  if (plain === '') return <span className="ln ln-blank">{' '}</span>;
  if (/^─+$/.test(plain)) return <span className="ln ln-rule">{plain}</span>;
  const kind = plain.startsWith('# ') ? 'ln-note' : 'ln-out';
  const style = { '--indent': plain.length - plain.trimStart().length } as CSSProperties;
  return (
    <span className={`ln ${kind}`} style={style}>
      {parseAnsi(text).map((segment, i) => (
        <span key={i} className={styleClasses(segment.style) || undefined} style={segment.style.fg?.startsWith('#') ? { color: segment.style.fg } : undefined}>
          {withGlyphs(segment.text)}
        </span>
      ))}
    </span>
  );
}

export function CommandLine({ text, caret }: { text: string; caret?: boolean }) {
  return (
    <span className="ln ln-cmd">
      <span className="ps1">$ </span>
      {text}
      {caret ? <span className="caret" /> : null}
    </span>
  );
}
