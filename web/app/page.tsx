import demoRun from './demo-run.json';
import { HeartMark } from './components/drawings.tsx';
import type { DemoLine } from './replay.ts';
import { loadCatalogue, loadRelease } from './release.ts';
import { Crew } from './sections/Crew.tsx';
import { DeadSources } from './sections/DeadSources.tsx';
import { Downloads } from './sections/Downloads.tsx';
import { Footer } from './sections/Footer.tsx';
import { Hero } from './sections/Hero.tsx';
import { Limits } from './sections/Limits.tsx';
import { Vote } from './sections/Vote.tsx';
import { WhereItRuns } from './sections/WhereItRuns.tsx';
import { REPO_URL } from './site.ts';

const NAV = [
  ['#sources', 'Sources'],
  ['#crew', 'Crew'],
  ['#vote', 'Vote'],
  ['#install', 'Where it runs'],
  ['#downloads', 'Install'],
  ['#limits', 'Limits'],
] as const;

export default function Page() {
  const release = loadRelease();
  const catalogue = loadCatalogue();
  const demo = demoRun as DemoLine[];
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar" id="top">
        <a className="brand" href="#top" aria-label="Dependency Guard, top of page">
          <HeartMark className="brand-mark" />
          <span className="brand-name">Dependency Guard</span>
        </a>
        <nav aria-label="Sections">
          <ul className="nav-links">
            {NAV.map(([href, label]) => (
              <li key={href}>
                <a href={href}>{label}</a>
              </li>
            ))}
          </ul>
        </nav>
        <a className="nav-repo" href={REPO_URL}>
          GitHub
        </a>
      </header>
      <main id="main">
        <Hero release={release} demo={demo} />
        <DeadSources />
        <Crew catalogue={catalogue} />
        <Vote />
        <WhereItRuns version={release?.version} />
        <Downloads release={release} />
        <Limits />
      </main>
      <Footer />
    </>
  );
}
