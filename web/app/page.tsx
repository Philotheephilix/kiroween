import demoRun from './demo-run.json';
import { SiteHeader } from './components/SiteHeader.tsx';
import type { DemoLine } from './replay.ts';
import { loadCatalogue, loadRelease } from './release.ts';
import { Consults } from './sections/Consults.tsx';
import { Crew } from './sections/Crew.tsx';
import { Demo } from './sections/Demo.tsx';
import { Footer } from './sections/Footer.tsx';
import { Hero } from './sections/Hero.tsx';
import { Install } from './sections/Install.tsx';
import { Kiro } from './sections/Kiro.tsx';
import { Limits } from './sections/Limits.tsx';
import { Steps } from './sections/Steps.tsx';

/** Nav labels repeat (or shorten) the headings they lead to. */
const NAV = [
  { id: 'how', label: 'How it works' },
  { id: 'crew', label: 'Crew' },
  { id: 'install', label: 'Install' },
  { id: 'kiro', label: 'Kiro' },
];

export default function Page() {
  const release = loadRelease();
  const catalogue = loadCatalogue();
  const demo = demoRun as DemoLine[];
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div id="top" />
      <SiteHeader items={NAV} />
      <main id="main">
        <Hero release={release} />
        <Demo lines={demo} />
        <Steps />
        <Crew catalogue={catalogue} />
        <Consults />
        <Limits />
        <Install release={release} />
        <Kiro />
      </main>
      <Footer />
    </>
  );
}
