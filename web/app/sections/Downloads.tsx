import { CopyButton } from '../components/CopyButton.tsx';
import { Plate } from '../components/Plate.tsx';
import { SiteOrigin } from '../components/SiteOrigin.tsx';
import { Snippet } from '../components/Snippet.tsx';
import type { Release } from '../release.ts';
import { formatSize } from '../release.ts';
import { REPO_URL, SITE_ORIGIN, packageSpec, repoTree, sitePath } from '../site.ts';

/** The site's own URL for a file in /downloads, origin swapped in on load. */
function DownloadUrl({ file }: { file: string }) {
  return (
    <>
      <SiteOrigin fallback={SITE_ORIGIN} />
      {sitePath(`/downloads/${file}`)}
    </>
  );
}

/** Never npx from inside the project under examination: its node_modules/.bin comes first on PATH. */
function npmCommands(version?: string): string {
  const spec = packageSpec(version);
  return `# install the depguard command, then scan a project
npm i -g ${spec}
depguard scan /path/to/project
# or once, without installing, from outside the project
cd ~ && npx --yes ${spec} scan /abs/path/to/project`;
}

const SOURCE = `git clone ${REPO_URL}.git
cd kiroween/cli && npm ci && npm run build
node dist/cli.js scan /path/to/project`;

function Tarball({ release }: { release: Release }) {
  return (
    <article className="jar" aria-labelledby="jar-title">
      <header className="jar-head">
        <p className="fig">The tarball, direct</p>
        <h3 id="jar-title">{release.file}</h3>
        <p className="jar-sub">
          Packed from <a href={repoTree('cli')}>cli/</a> by <code>npm pack</code> when this site was built
          <span aria-hidden="true"> · </span>
          <time dateTime={release.builtAt}>{release.builtAt.slice(0, 10)}</time>
        </p>
      </header>

      <dl className="jar-facts">
        <div>
          <dt>version</dt>
          <dd>{release.version}</dd>
        </div>
        <div>
          <dt>size</dt>
          <dd>
            {formatSize(release.size)} <span className="muted">({release.size.toLocaleString('en-US')} bytes)</span>
          </dd>
        </div>
        <div className="jar-sri" data-copy-scope="">
          <dt>sha512</dt>
          <dd>
            <code data-copy-source="" className="sri">
              {release.integrity}
            </code>
            <CopyButton label="the sha512 integrity" />
          </dd>
        </div>
      </dl>

      <div className="jar-actions">
        <a className="btn btn-primary" href={sitePath(`/downloads/${release.file}`)} download={release.file}>
          <svg className="btn-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path d="M10 3.2v9.4M6.2 9.2l3.8 3.8 3.8-3.8M4 15.6c3.9.6 8.1.6 12 0" />
          </svg>
          <span>
            Download <span className="btn-sub">{formatSize(release.size)}</span>
          </span>
        </a>
        <a className="text-link" href={sitePath(`/downloads/${release.latest}`)}>
          {release.latest}
        </a>
      </div>

      <Snippet title="Install it" label="the tarball install command" lang="sh">
        npm i -g <DownloadUrl file={release.latest} />
      </Snippet>
      <Snippet title="Or check its sha512 first, then install" label="the verify-then-install commands" lang="sh">
        {'curl -fsSLo dependency-guard.tgz \\\n  '}
        <DownloadUrl file={release.file} />
        {'\nsri="sha512-$(openssl dgst -sha512 -binary dependency-guard.tgz \\\n  | openssl base64 -A)"'}
        {`\n[ "$sri" = "${release.integrity}" ] \\\n  && npm i -g ./dependency-guard.tgz`}
      </Snippet>
    </article>
  );
}

function MissingTarball() {
  return (
    <article className="jar jar-empty" aria-labelledby="jar-title">
      <p className="fig">The tarball, direct</p>
      <h3 id="jar-title">Not packed in this build</h3>
      <p>
        The tarball is packed from <code>cli/</code> when the site is built (<code>npm run build</code> in <code>web/</code>). This
        build ran without it; install from npm or from source instead.
      </p>
    </article>
  );
}

export function Downloads({ release }: { release: Release | null }) {
  const unpublished = release?.onRegistry === false;
  return (
    <Plate
      id="downloads"
      numeral={null}
      kicker="Downloads"
      title="Install & Download"
      lede={
        <p>
          Node.js 22 or newer. One runtime dependency (<code>diff</code>): a supply-chain tool keeps its own supply chain small.
        </p>
      }
    >
      <div className="downloads">
        {release ? <Tarball release={release} /> : <MissingTarball />}

        <div className="downloads-side">
          <section className="dl-card" aria-labelledby="dl-npm">
            <p className="fig">From npm</p>
            <h3 id="dl-npm">dependency-guard</h3>
            <Snippet label="the npm commands" lang="sh" code={npmCommands(release?.version)} />
            {unpublished ? (
              <p className="note">
                The name was not yet on the npm registry when this page was built. Until it is, install the tarball: it is the same{' '}
                <code>cli/</code>, packed by <code>npm pack</code>.
              </p>
            ) : null}
          </section>

          <section className="dl-card" aria-labelledby="dl-source">
            <p className="fig">From source</p>
            <h3 id="dl-source">
              github.com/
              <wbr />
              Philotheephilix/
              <wbr />
              kiroween
            </h3>
            <Snippet label="the build-from-source commands" lang="sh" code={SOURCE} />
            <p className="note">
              MIT licensed. The tamper demo runs with <code>bash cli/scripts/demo.sh</code>.
            </p>
          </section>
        </div>
      </div>
    </Plate>
  );
}
