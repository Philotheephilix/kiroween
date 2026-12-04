import { CrewPipeline } from '../components/CrewPipeline.tsx';
import { CREW, STEPS, VERDICTS, checkAgainstCatalogue } from '../content.ts';
import type { CatalogueEntry } from '../release.ts';

/**
 * How it works: the scan as a pipeline that draws itself (ledger, reanimate, census, the four organs,
 * the verdict), the organs as buttons that explain themselves, and the verdicts with their exit codes.
 */
export function HowItWorks({ catalogue }: { catalogue: CatalogueEntry[] }) {
  // The codes the organs show must exist in the built CLI's catalogue, under the same organ and severity.
  checkAgainstCatalogue(catalogue);
  return (
    <section className="band scene" id="how" aria-labelledby="how-title" data-scene="" data-scene-level="0.55" data-scene-tone="0" data-play="false">
      <h2 id="how-title" data-field="focus">
        How it works
      </h2>
      <p className="lede" data-field="focus">
        Your lockfile verified each download once. Autopsy checks what is on disk now. Four organs vote: one critical finding makes a MONSTER.
      </p>
      <ol className="sr-only">
        {STEPS.map((step) => (
          <li key={step.title}>
            {step.title} ({step.source}): {step.text}
          </li>
        ))}
        <li>The crew: {CREW.map((c) => c.organ).join(', ')}.</li>
      </ol>
      <CrewPipeline />
      <dl className="verdicts" aria-label="Verdicts and exit codes" data-field="focus">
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
      <p className="verdicts-note" data-field="focus">
        <code>? UNVERIFIED</code> means no MONSTER, but some bodies could not be rebuilt. UNKNOWN exits 3 under <code>--strict</code>, or when nothing
        could be verified.
      </p>
    </section>
  );
}
