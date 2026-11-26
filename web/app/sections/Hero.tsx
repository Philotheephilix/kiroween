import type { DemoLine } from '../replay.ts';
import type { Release } from '../release.ts';
import { formatSize } from '../release.ts';
import { BINARY, REPO_URL, packageSpec, repoFile, sitePath } from '../site.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { ReplayButton } from '../components/ReplayButton.tsx';
import { Terminal } from '../components/Terminal.tsx';
import { VerdictWord } from '../components/VerdictWord.tsx';

export function Hero({ release, demo }: { release: Release | null; demo: DemoLine[] }) {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-copy">
        <p className="eyebrow">
          An autopsy for <code>node_modules</code>
        </p>
        <h1 id="hero-title">
          <span className="h1-line">Your lockfile verifies the download.</span>{' '}
          <span className="h1-line">
            Nothing verifies what’s on your disk <em className="now">now</em>.
          </span>
        </h1>
        <p className="lede">
          Dependency Guard reanimates every npm package from its published remains. An autopsy crew of four examiners then rules on the
          copy in <code>node_modules</code>: <VerdictWord verdict="ALIVE" /> if it is the body that was published, a{' '}
          <VerdictWord verdict="MONSTER" /> if something was stitched in afterwards.
        </p>

        <div className="hero-cmd" data-copy-scope="">
          <span className="hero-ps1" aria-hidden="true">
            $
          </span>
          <code data-copy-source="">
            npm i -g <span className="cmd-token">{packageSpec(release?.version)}</span>
            {` && ${BINARY} scan`}
          </code>
          <CopyButton label="the scan command" />
        </div>

        <div className="hero-actions">
          <ReplayButton className="btn btn-primary" target="demo">
            <PlayIcon />
            <span>Watch it catch a tamper</span>
          </ReplayButton>
          {release ? (
            <a className="btn btn-ghost" href={sitePath(`/downloads/${release.latest}`)} download={release.file}>
              <DownloadIcon />
              <span>
                Download <span className="btn-sub">.tgz · {formatSize(release.size)}</span>
              </span>
            </a>
          ) : (
            <a className="btn btn-ghost" href="#downloads">
              <DownloadIcon />
              <span>Download</span>
            </a>
          )}
          <a className="btn btn-ghost" href={REPO_URL}>
            <GitHubIcon />
            <span>GitHub</span>
          </a>
        </div>
        <p className="hero-meta">
          Node 22+ <span aria-hidden="true">·</span> npm lockfiles v2/v3 <span aria-hidden="true">·</span> one runtime dependency{' '}
          <span aria-hidden="true">·</span> MIT
        </p>
      </div>

      <div className="hero-figure">
        <Terminal
          id="demo"
          lines={demo}
          title="~/depguard-demo"
          label="Recorded terminal session: a clean scan, a tamper, and a second scan"
          caption={
            <>
              A real run of <a href={repoFile('cli/scripts/demo.sh')}>cli/scripts/demo.sh</a>, recorded with colours and replayed: the
              clean install is <VerdictWord verdict="ALIVE" />; one appended line makes <code>is-odd</code> a{' '}
              <VerdictWord verdict="MONSTER" /> and the scan exits <code>1</code>.
            </>
          }
        />
      </div>
    </section>
  );
}

function PlayIcon() {
  return (
    <svg className="btn-icon btn-icon-fill" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M6 3.8v12.4c0 .5.5.8.9.5l9.3-6.2c.4-.3.4-.8 0-1L6.9 3.3c-.4-.3-.9 0-.9.5Z" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg className="btn-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M10 3.2v9.4M6.2 9.2l3.8 3.8 3.8-3.8M4 15.6c3.9.6 8.1.6 12 0" />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg className="btn-icon btn-icon-fill" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 .2a8 8 0 0 0-2.5 15.6c.4 0 .5-.2.5-.4v-1.5c-2.2.5-2.7-1-2.7-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.3 1.9.9 2.4.7 0-.5.3-.9.5-1.1-1.8-.2-3.6-.9-3.6-4 0-.9.3-1.6.8-2.1-.1-.2-.4-1 .1-2.1 0 0 .7-.2 2.2.8a7.5 7.5 0 0 1 4 0c1.5-1 2.2-.8 2.2-.8.4 1.1.2 1.9.1 2.1.5.6.8 1.3.8 2.1 0 3.1-1.9 3.8-3.6 4 .3.3.6.8.6 1.5v2.2c0 .2.1.5.6.4A8 8 0 0 0 8 .2Z" />
    </svg>
  );
}
