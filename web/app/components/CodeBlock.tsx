/**
 * A copy-paste code block: a file label, Copy, an optional Download of the
 * real file, and lightly highlighted code (comments, keys, strings).
 * Highlighting runs at build time; the page ships only the spans.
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

export interface FileLink {
  href: string;
  /** Saved file name (the download attribute). */
  file: string;
}

interface CodeBlockProps {
  /** A file name or what the block is for. */
  title: string;
  /** Names the copy button for assistive tech: "Copy <label>". */
  label: string;
  lang: Lang;
  /** Highlighted code; or pass children for code with live parts (e.g. <SiteOrigin>). */
  code?: string;
  children?: ReactNode;
  download?: FileLink | null;
}

export function CodeBlock({ title, label, lang, code, children, download }: CodeBlockProps) {
  return (
    <figure className="code" data-copy-scope="">
      <figcaption className="code-bar">
        <span className="code-title">{title}</span>
        <span className="code-actions">
          <CopyButton label={label} />
          {download ? (
            <a className="code-btn" href={download.href} download={download.file} aria-label={`Download ${download.file}`}>
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M8 2.5v7.6M4.9 7.3 8 10.4l3.1-3.1M3 13.2h10" />
              </svg>
              <span>Download</span>
            </a>
          ) : null}
        </span>
      </figcaption>
      {/* Focusable: long lines scroll sideways inside the block, and keyboard users can scroll it too. */}
      <pre className="code-body" tabIndex={0}>
        <code data-copy-source="">{code !== undefined ? highlight(code, lang) : children}</code>
      </pre>
    </figure>
  );
}
