import { ACTION_STEPS, ACTION_WORKFLOW, MCP_CONFIG, cliCommands, dataUrl } from '../content.ts';
import { CodeBlock } from '../components/CodeBlock.tsx';
import type { FileLink } from '../components/CodeBlock.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { SiteOrigin } from '../components/SiteOrigin.tsx';
import { Tabs } from '../components/Tabs.tsx';
import type { Release } from '../release.ts';
import { formatSize } from '../release.ts';
import { SITE_ORIGIN, packageSpec, repoFile, repoTree, sitePath } from '../site.ts';

/** The site's own URL for a file in /downloads, origin swapped in on load. */
function DownloadUrl({ file }: { file: string }) {
  return (
    <>
      <SiteOrigin fallback={SITE_ORIGIN} />
      {sitePath(`/downloads/${file}`)}
    </>
  );
}

function tarball(release: Release | null): FileLink | null {
  return release ? { href: sitePath(`/downloads/${release.file}`), file: release.file } : null;
}

function Unpublished({ release }: { release: Release | null }) {
  if (release?.onRegistry !== false) return null;
  return (
    <p className="note">
      <code>autopsy-cli</code> was not on the npm registry when this page was built. Until it is, use the{' '}
      <a href="#install-download">tarball</a>: the same <code>cli/</code>, packed by <code>npm pack</code>.
    </p>
  );
}

function CliPanel({ release }: { release: Release | null }) {
  return (
    <>
      <CodeBlock title="shell" label="the CLI commands" lang="sh" code={cliCommands(release?.version)} download={tarball(release)} />
      <p className="note">
        Node.js 22 or newer. Never run <code>npx</code> inside the project you check: it puts that project’s{' '}
        <code>node_modules/.bin</code> first on <code>PATH</code>, so a tampered tree could replace the scanner. The bare name{' '}
        <code>autopsy</code> is an unrelated package on npm: install <code>autopsy-cli</code>.
      </p>
      <Unpublished release={release} />
    </>
  );
}

function ActionPanel() {
  return (
    <>
      <CodeBlock
        title=".github/workflows/*.yml (steps)"
        label="the GitHub Action steps"
        lang="yaml"
        code={ACTION_STEPS}
        download={{ href: dataUrl(ACTION_WORKFLOW, 'text/yaml'), file: 'autopsy.yml' }}
      />
      <p className="note">
        Fails the job on a MONSTER, annotates critical findings and writes an autopsy table to the job summary. Download saves a complete
        workflow. <a href={repoFile('action.yml')}>action.yml</a>
      </p>
    </>
  );
}

function McpPanel({ release }: { release: Release | null }) {
  const version = release?.version;
  return (
    <>
      <CodeBlock
        title=".kiro/settings/mcp.json"
        label="the MCP configuration"
        lang="json"
        code={MCP_CONFIG}
        download={{ href: dataUrl(MCP_CONFIG, 'application/json'), file: 'mcp.json' }}
      />
      <p className="note">
        Install first with <code>npm i -g {packageSpec(version)}</code>. Three read-only tools: <code>autopsy_project</code>,{' '}
        <code>autopsy_package</code>, <code>explain_finding</code>. Works in any MCP client, or add the{' '}
        <a href={repoTree('kiro-power')}>Kiro power</a>.
      </p>
      <Unpublished release={release} />
    </>
  );
}

function DownloadPanel({ release }: { release: Release | null }) {
  if (!release) {
    return (
      <p className="note">
        The tarball is packed from <code>cli/</code> when the site is built. This build ran without it: install from npm or from{' '}
        <a href={repoTree('cli')}>source</a>.
      </p>
    );
  }
  return (
    <>
      <CodeBlock title="shell" label="the tarball install commands" lang="sh" download={tarball(release)}>
        <span className="tok-comment"># install it from this site</span>
        {'\nnpm i -g '}
        <DownloadUrl file={release.file} />
        {'\n\n'}
        <span className="tok-comment"># or check its sha512 first</span>
        {'\ncurl -fsSLo autopsy-cli.tgz '}
        <DownloadUrl file={release.file} />
        {'\nsri="sha512-$(openssl dgst -sha512 -binary autopsy-cli.tgz | openssl base64 -A)"'}
        {`\nif [ "$sri" = "${release.integrity}" ]; then npm i -g ./autopsy-cli.tgz; else echo "sha512 mismatch: got $sri" >&2; false; fi`}
      </CodeBlock>
      <dl className="facts">
        <div>
          <dt>file</dt>
          <dd>{release.file}</dd>
        </div>
        <div>
          <dt>size</dt>
          <dd>{formatSize(release.size)}</dd>
        </div>
        <div className="facts-sri" data-copy-scope="">
          <dt>sha512</dt>
          <dd>
            <code data-copy-source="">{release.integrity}</code>
            <CopyButton label="the sha512 integrity" />
          </dd>
        </div>
      </dl>
    </>
  );
}

export function Install({ release }: { release: Release | null }) {
  return (
    <section className="band scene" id="install" aria-labelledby="install-title" data-scene="" data-scene-level="0.35" data-scene-tone="0" data-scene-fps="30">
      <h2 id="install-title">Install</h2>
      <p className="lede">The same autopsy, verdicts and exit codes in a terminal, in CI and for agents. One runtime dependency.</p>
      <Tabs
        label="Ways to install Autopsy"
        items={[
          { id: 'install-cli', title: 'CLI', content: <CliPanel release={release} /> },
          { id: 'install-action', title: 'GitHub Action', content: <ActionPanel /> },
          { id: 'install-mcp', title: 'MCP', content: <McpPanel release={release} /> },
          { id: 'install-download', title: 'Download', content: <DownloadPanel release={release} /> },
        ]}
      />
    </section>
  );
}
