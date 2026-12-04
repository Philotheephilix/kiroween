import { KIRO } from '../content.ts';
import { repoFile, repoTree } from '../site.ts';

export function Kiro() {
  return (
    <section className="band scene" id="kiro" aria-labelledby="kiro-title" data-scene="" data-scene-level="0.4" data-scene-tone="0" data-scene-fps="30">
      <h2 id="kiro-title">Built with Kiro</h2>
      <p className="lede">The specs and steering came first, then the code. All of it is in the repository.</p>
      <ul className="kiro">
        {KIRO.map((tile) => (
          <li key={tile.path}>
            <a className="kiro-tile" href={tile.path.endsWith('.json') ? repoFile(tile.href) : repoTree(tile.href)}>
              <span className="kiro-path">{tile.path}</span>
              <span className="kiro-items">{tile.items.join(', ')}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
