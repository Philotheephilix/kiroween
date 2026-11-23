/**
 * A copy-paste code block: a caption, a copy button and lightly highlighted
 * code (comments, keys, strings). Highlighting runs at build time; the page
 * ships only the spans.
 */
import type { ReactNode } from 'react';
import { CopyButton } from './CopyButton.tsx';

export type Lang = 'sh' | 'yaml' | 'json' | 'text';

const RULES: Record<Lang, RegExp | null> = {
  sh: /(?<comment>(?<=^|\s)#.*$)|(?<str>'[^'\n]*'|"(?:[^"\\\n]|\\.)*")/gm,
  yaml: /(?<comment>(?<=^|\s)#.*$)|(?<key>(?<=^\s*(?:- )?)[\w.-]+(?=:))|(?<str>'[^'\n]*'|"(?:[^"\\\n]|\\.)*")/gm,
  json: /(?<key>"(?:[^"\\\n]|\\.)*"(?=\s*:))|(?<str>"(?:[^"\\\n]|\\.)*")/g,
  text: null,
};

export function highlight(code: string, lang: Lang): ReactNode[] {
  const rule = RULES[lang];
  if (!rule) return [code];
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of code.matchAll(rule)) {
    const kind = Object.entries(match.groups ?? {}).find(([, value]) => value !== undefined)?.[0];
    if (!kind || match[0] === '') continue;
    if (match.index > last) out.push(code.slice(last, match.index));
    out.push(
      <span key={match.index} className={`tok-${kind}`}>
        {match[0]}
      </span>,
    );
    last = match.index + match[0].length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

const LANG_NAMES: Record<Lang, string> = { sh: 'shell', yaml: 'yaml', json: 'json', text: 'text' };

interface SnippetProps {
  /** Caption: a file name or what the block is for. */
  title?: string;
  /** Names the copy button for assistive tech: "Copy <label>". */
  label: string;
  lang: Lang;
  /** Highlighted code; or pass children for code with live parts (e.g. <SiteOrigin>). */
  code?: string;
  children?: ReactNode;
}

export function Snippet({ title, label, lang, code, children }: SnippetProps) {
  return (
    <figure className="snippet" data-copy-scope="">
      <figcaption className="snippet-bar">
        <span className="snippet-title">{title ?? LANG_NAMES[lang]}</span>
        <CopyButton label={label} />
      </figcaption>
      {/* Focusable: long lines scroll sideways inside the box, and keyboard users can scroll it too. */}
      <pre className="snippet-code" tabIndex={0}>
        <code data-copy-source="">{code !== undefined ? highlight(code, lang) : children}</code>
      </pre>
    </figure>
  );
}
