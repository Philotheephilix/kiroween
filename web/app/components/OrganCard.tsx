/**
 * One examiner of the autopsy crew: its drawing, the one question it answers,
 * how it answers, a real finding it raised, and other codes it can raise.
 */
import type { ReactNode } from 'react';
import type { Severity } from '../release.ts';
import { OrganDrawing } from './drawings.tsx';
import type { OrganName } from './drawings.tsx';
import { TermLine } from './TermLine.tsx';

export interface OrganSpec {
  organ: OrganName;
  numeral: string;
  question: string;
  method: ReactNode;
  /** A critical finding from a real run, as the report prints it. */
  finding: { code: string; message: string; detail: string[] };
  evidenceCaption: string;
  codes: { code: string; severity: Severity }[];
}

const SEVERITY_MARK: Record<Severity, string> = { critical: '✗', warn: '~', info: 'i' };

/** The finding in the CLI's own colours: red ✗, bold red code, dim evidence. */
function reportLines({ code, message, detail }: OrganSpec['finding']): string[] {
  const red = (s: string) => `\u001b[31m${s}\u001b[39m`;
  const bold = (s: string) => `\u001b[1m${s}\u001b[22m`;
  const dim = (s: string) => `\u001b[2m${s}\u001b[22m`;
  return [`${red('✗')} ${bold(red(code))} ${message}`, ...detail.map((line) => (line.startsWith('+ ') ? red(`  ${line}`) : dim(`  ${line}`)))];
}

export function OrganCard({ spec }: { spec: OrganSpec }) {
  return (
    <article className="organ" aria-labelledby={`organ-${spec.organ}`}>
      <header className="organ-head">
        <OrganDrawing organ={spec.organ} className="organ-drawing" />
        <div>
          <p className="organ-no">Organ {spec.numeral}</p>
          <h3 id={`organ-${spec.organ}`} className="organ-name">
            {spec.organ}
          </h3>
        </div>
      </header>
      <p className="organ-question">{spec.question}</p>
      <p className="organ-method">{spec.method}</p>
      <figure className="evidence">
        <pre>
          <code>
            {reportLines(spec.finding).map((line, i) => (
              <TermLine key={i} text={line} />
            ))}
          </code>
        </pre>
        <figcaption>{spec.evidenceCaption}</figcaption>
      </figure>
      <div className="organ-codes">
        <p className="organ-codes-label">Also raises</p>
        <ul>
          {spec.codes.map(({ code, severity }) => (
            <li key={code} className="code-chip" data-severity={severity}>
              <span className="code-mark" aria-hidden="true">
                {SEVERITY_MARK[severity]}
              </span>
              <code>{code}</code>
              <span className="sr-only"> ({severity})</span>
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}
