import { CREW, VERDICTS, checkAgainstCatalogue } from '../content.ts';
import { OrganIcon } from '../components/icons.tsx';
import type { CatalogueEntry } from '../release.ts';

export function Crew({ catalogue }: { catalogue: CatalogueEntry[] }) {
  // The codes on the cards must exist in the built CLI's catalogue, under the same organ and severity.
  checkAgainstCatalogue(catalogue);
  return (
    <section className="band" id="crew" aria-labelledby="crew-title">
      <h2 id="crew-title">The autopsy crew</h2>
      <p className="lede">Four organs examine every package on their own, then vote. One critical finding from any of them makes a MONSTER.</p>
      <ul className="crew">
        {CREW.map(({ organ, text, example }) => (
          <li key={organ} className="organ">
            <span className="organ-tile">
              <OrganIcon organ={organ} />
            </span>
            <h3>{organ}</h3>
            <p>{text}</p>
            <p className="organ-example">
              <span className="sr-only">Example finding: </span>
              <code>{example.code}</code>
            </p>
          </li>
        ))}
      </ul>

      <dl className="verdicts" aria-label="Verdicts and exit codes">
        {VERDICTS.map((v) => (
          <div key={v.label} className="verdict-item" data-outcome={v.outcome}>
            <dt>
              <span className="dot" aria-hidden="true" />
              {v.label}
            </dt>
            <dd>exit {v.exit}</dd>
          </div>
        ))}
      </dl>
      <p className="verdicts-note">
        <code>? UNVERIFIED</code> means no MONSTER, but some bodies could not be rebuilt. UNKNOWN exits 3 under <code>--strict</code>, or
        when nothing could be verified.
      </p>
    </section>
  );
}
