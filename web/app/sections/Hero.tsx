import { heroCommand } from '../content.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { DotMatrix } from '../components/DotMatrix.tsx';
import { PlayIcon } from '../components/icons.tsx';
import { ReplayButton } from '../components/ReplayButton.tsx';
import type { Release } from '../release.ts';

const ROUTES = [
  ['#install-cli', 'CLI'],
  ['#install-action', 'CI gate'],
  ['#install-mcp', 'MCP'],
] as const;

export function Hero({ release }: { release: Release | null }) {
  const command = heroCommand(release?.version);
  const [install, scan] = command.split(' && ');
  return (
    <section className="hero" aria-labelledby="hero-title">
      <DotMatrix focus=".hero-copy" />
      <div className="hero-copy">
        <ul className="hero-routes" aria-label="Ways to run it">
          {ROUTES.map(([href, label]) => (
            <li key={href}>
              <a href={href}>
                <span aria-hidden="true">→ </span>
                {label}
              </a>
            </li>
          ))}
        </ul>
        <h1 id="hero-title">
          Verify what’s installed,
          <br />
          <span className="h1-soft">before it runs.</span>
        </h1>
        <p className="hero-sub">
          Dependency Guard rebuilds every package’s published body from your lockfile, npm cache and registry. Then an autopsy crew rules
          each copy in <code>node_modules</code>: ALIVE or MONSTER.
        </p>
        <div className="hero-actions">
          <div className="pill pill-solid hero-cmd" data-copy-scope="">
            <code data-copy-source="">
              <span className="nowrap">{install}</span> <span className="nowrap">&amp;&amp; {scan}</span>
            </code>
            <CopyButton label="the install and scan command" />
          </div>
          <ReplayButton className="pill pill-glass" target="demo">
            <PlayIcon />
            <span>Watch it catch a tamper</span>
          </ReplayButton>
        </div>
        {release?.onRegistry === false ? (
          <p className="hero-note">
            Not on the npm registry yet. <a href="#install-download">Install the tarball</a> instead.
          </p>
        ) : null}
      </div>
      <div className="mist" aria-hidden="true" />
    </section>
  );
}
