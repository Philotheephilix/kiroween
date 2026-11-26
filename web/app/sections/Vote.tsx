import { Plate } from '../components/Plate.tsx';
import { VerdictWord } from '../components/VerdictWord.tsx';
import type { VerdictName } from '../components/VerdictWord.tsx';

/** Plate III: the vote (cli/src/verdict.ts) and the exit codes (EXIT in cli/src/types.ts). */

interface Tag {
  verdict: VerdictName;
  rule: string;
  exit: string;
  exitNote: string;
}

const TAGS: Tag[] = [
  {
    verdict: 'ALIVE',
    rule: 'byte-diff compared every file with the true body, and no organ raised a critical finding.',
    exit: 'exit 0',
    exitNote: 'when no body is a monster; the verdict reads ? UNVERIFIED if some are UNKNOWN',
  },
  {
    verdict: 'MONSTER',
    rule: 'At least one critical finding, from any organ. One condemning organ is enough; the others cannot outvote it.',
    exit: 'exit 1',
    exitNote: 'if any body is a monster',
  },
  {
    verdict: 'UNKNOWN',
    rule: 'The true body could not be reanimated: offline cache miss, git or file dependency, registry unreachable. Reported, never a silent pass.',
    exit: 'exit 3',
    exitNote: 'with --strict, or when no body could be verified',
  },
];

const SEVERITIES = [
  { name: 'critical', mark: '✗', text: 'The evidence alone proves tampering or a forged ledger. One is enough to condemn.' },
  { name: 'warn', mark: '~', text: 'A scar: suspicious but explainable. Patched files, strays, drift. Reported, never condemning.' },
  { name: 'info', mark: 'i', text: 'Context: a verified signature, a published install script, files grown by a native build.' },
];

export function Vote() {
  return (
    <Plate
      id="vote"
      numeral="III"
      title="The Vote"
      lede={
        <p>
          The verdict is a pure function of the four organ reports. It reads no disk, no network and no clock, so it is tested with
          generated reports: one condemning organ makes a <VerdictWord verdict="MONSTER" />, always.
        </p>
      }
    >
      <ol className="tags">
        {TAGS.map((tag) => (
          <li key={tag.verdict} className="tag" data-verdict={tag.verdict}>
            <span className="tag-hole" aria-hidden="true" />
            <p className="tag-verdict">
              <VerdictWord verdict={tag.verdict} mark />
            </p>
            <p className="tag-rule">{tag.rule}</p>
            <p className="tag-exit">
              <span className="stamp">{tag.exit}</span> <span className="tag-exit-note">{tag.exitNote}</span>
            </p>
          </li>
        ))}
      </ol>

      <div className="vote-grid">
        <figure className="formula">
          <figcaption>The rule, as <code>cli/src/verdict.ts</code> applies it</figcaption>
          <pre>
            <code>
              <span className="tok-comment"># each patient</span>
              {'\n'}any organ condemns{'      '}→ <span className="verdict-monster">MONSTER</span>
              {'\n'}byte-diff examined it{'   '}→ <span className="verdict-alive">ALIVE</span>
              {'\n'}otherwise{'               '}→ <span className="verdict-unknown">UNKNOWN</span>
              {'\n\n'}
              <span className="tok-comment"># the whole scan</span>
              {'\n'}any patient MONSTER{'     '}→ exit 1
              {'\n'}--strict and UNKNOWN{'    '}→ exit 3
              {'\n'}nothing verified{'        '}→ exit 3
              {'\n'}usage or ledger error{'   '}→ exit 2
              {'\n'}otherwise{'               '}→ exit 0
            </code>
          </pre>
        </figure>

        <dl className="severities">
          {SEVERITIES.map((s) => (
            <div key={s.name} className="severity-row" data-severity={s.name}>
              <dt>
                <span className="code-mark" aria-hidden="true">
                  {s.mark}
                </span>{' '}
                {s.name}
              </dt>
              <dd>{s.text}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Plate>
  );
}
