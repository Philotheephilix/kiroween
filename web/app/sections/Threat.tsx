import { CaseTags } from '../components/diagrams/CaseTags.tsx';
import { LureChain } from '../components/diagrams/LureChain.tsx';

/**
 * Why: the developer laptop is the attack surface (four researched incidents as toe tags; the first
 * floods the field red), then how they get in (a take-home test through `npm install`, and the same
 * chain from people you trust). Each drawing has a wide and a tall variant; CSS shows one.
 */
export function Threat() {
  return (
    <>
      <section
        className="band scene scene-red"
        id="why"
        aria-labelledby="why-title"
        data-scene=""
        data-scene-level="0.8"
        data-scene-tone="0"
        data-play="false"
      >
        <h2 id="why-title" data-field="focus">
          The developer laptop is the attack surface
        </h2>
        <CaseTags step={4} portrait={false} auto={700} className="figure figure-wide" view="100 262 1720 676" />
        <CaseTags step={4} portrait auto={700} className="figure figure-tall" view="0 62 600 856" />
      </section>
      <section
        className="band band-follow scene scene-red"
        id="lure"
        aria-labelledby="lure-title"
        data-scene=""
        data-scene-level="0.8"
        data-scene-tone="1"
        data-play="false"
      >
        <h2 id="lure-title" data-field="focus">
          How they get in
        </h2>
        <LureChain step={0} portrait={false} autoTrust className="figure figure-wide" view="80 292 1780 650" />
        <LureChain step={0} portrait autoTrust className="figure figure-tall" view="0 8 600 860" />
      </section>
    </>
  );
}
