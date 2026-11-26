import { LIMITS } from '../content.ts';
import { repoFile } from '../site.ts';

export function Limits() {
  return (
    <section className="band" id="limits" aria-labelledby="limits-title">
      <h2 id="limits-title">What it doesn’t catch</h2>
      <p className="lede">
        The edges of the method, in short. <a href={`${repoFile('README.md')}#honest-limits`}>All of them</a> are in the README.
      </p>
      <ul className="limits">
        {LIMITS.map((limit) => (
          <li key={limit.lead}>
            <strong>{limit.lead}</strong> {limit.text}
          </li>
        ))}
      </ul>
    </section>
  );
}
