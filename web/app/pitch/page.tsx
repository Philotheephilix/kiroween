import type { Metadata } from 'next';
import demoRun from '../demo-run.json';
import type { DemoLine } from '../replay.ts';
import { formatSize, loadRelease } from '../release.ts';
import { BASE_PATH, PACKAGE_NAME, REPO_URL, SITE_ORIGIN, sitePath } from '../site.ts';
import { Deck } from './Deck.tsx';
import type { LiveRelease } from './slides/Live.tsx';
import './pitch.css';

export const metadata: Metadata = {
  title: 'Autopsy — pitch',
  description: 'The Autopsy pitch deck: verify what’s installed, before it runs.',
  robots: { index: false, follow: false },
  alternates: { canonical: `${BASE_PATH}/pitch/` },
};

/** The deck, with the release facts read at build time (release.json via release.ts). */
export default function PitchPage() {
  const packed = loadRelease();
  const release: LiveRelease | null = packed
    ? {
        version: packed.version,
        size: formatSize(packed.size),
        onRegistry: packed.onRegistry,
        tarballUrl: `${SITE_ORIGIN}${sitePath(`/downloads/${packed.file}`)}`,
      }
    : null;
  const links = {
    npm: `https://www.npmjs.com/package/${PACKAGE_NAME}`,
    repo: REPO_URL,
    site: `${SITE_ORIGIN}${sitePath('/')}`,
  };
  return <Deck release={release} demo={demoRun as DemoLine[]} links={links} />;
}
