import { Checkpoint } from '../components/diagrams/Checkpoint.tsx';

/** Never trust other code: parcels pass the Autopsy checkpoint; the tampered one is stopped, and the field heals. */
export function Gate() {
  return (
    <section
      className="band scene"
      id="checkpoint"
      aria-labelledby="checkpoint-title"
      data-scene=""
      data-scene-level="0.85"
      data-scene-tone="1"
      data-play="false"
    >
      <h2 id="checkpoint-title" data-field="focus">
        Never trust other code
      </h2>
      <p className="lede" data-field="focus">
        Each installed package is compared with what was published. The one that changed is a MONSTER.
      </p>
      <Checkpoint portrait={false} className="figure figure-wide" view="90 212 1760 792" />
      <Checkpoint portrait className="figure figure-tall" view="0 14 600 976" />
    </section>
  );
}
