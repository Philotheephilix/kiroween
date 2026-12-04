import demoRun from './demo-run.json';
import { SiteHeader } from './components/SiteHeader.tsx';
import type { DemoLine } from './replay.ts';
import { loadCatalogue, loadRelease } from './release.ts';
import { PageField } from './components/PageField.tsx';
import { Consults } from './sections/Consults.tsx';
import { Demo } from './sections/Demo.tsx';
import { Footer } from './sections/Footer.tsx';
import { Gate } from './sections/Gate.tsx';
import { Guard } from './sections/Guard.tsx';
import { Hero } from './sections/Hero.tsx';
import { HowItWorks } from './sections/HowItWorks.tsx';
import { Install } from './sections/Install.tsx';
import { Kiro } from './sections/Kiro.tsx';
import { Limits } from './sections/Limits.tsx';
import { Threat } from './sections/Threat.tsx';

/** Nav labels repeat (or shorten) the headings they lead to. */
const NAV = [
  { id: 'how', label: 'How it works' },
  { id: 'guard', label: 'When it checks' },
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
      <PageField />
      <main id="main">
        <Hero release={release} />
        <Threat />
        <Gate />
        <Demo lines={demo} />
        <HowItWorks catalogue={catalogue} />
        <Guard />
        <Consults />
        <Limits />
        <Install release={release} />
        <Kiro />
      </main>
      <Footer />
    </>
  );
}
