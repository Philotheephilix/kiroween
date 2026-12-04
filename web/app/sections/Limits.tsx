import type { ReactNode } from 'react';
import { LIMITS } from '../content.ts';

/** `code` spans in otherwise plain text. */
function withCode(text: string): ReactNode[] {
  return text.split(/`([^`]+)`/).map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));
}
import { repoFile } from '../site.ts';

export function Limits() {
  return (
    <section className="band scene" id="limits" aria-labelledby="limits-title" data-scene="" data-scene-level="0.35" data-scene-tone="1" data-scene-fps="30">
      <h2 id="limits-title">What it doesn’t catch</h2>
      <p className="lede">
        The edges of the method, in short. <a href={`${repoFile('README.md')}#honest-limits`}>All of them</a> are in the README.
      </p>
      <ul className="limits">
        {LIMITS.map((limit) => (
          <li key={limit.lead}>
            <strong>{limit.lead}</strong> {withCode(limit.text)}
          </li>
        ))}
      </ul>
    </section>
  );
}
