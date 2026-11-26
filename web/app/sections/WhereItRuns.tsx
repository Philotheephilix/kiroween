import { Plate } from '../components/Plate.tsx';
import { Snippet } from '../components/Snippet.tsx';
import { Tabs } from '../components/Tabs.tsx';
import { POWER_URL, packageSpec, repoFile, repoTree } from '../site.ts';

/**
 * Plate IV. Every snippet mirrors a file in the repository: README.md,
 * action.yml, kiro-power/ and cli/src/mcp.ts. No snippet runs npx inside the
 * project under examination (cli-and-ci Requirement 1.11): npx puts that
 * project's node_modules/.bin first on PATH. The Kiro MCP snippet is the global
 * `depguard mcp` for the reader's own project; this repository's
 * .kiro/settings/mcp.json runs the local build instead, and the panel says so.
 */

function cliCommands(spec: string): string {
  return `# install the depguard command once
npm i -g ${spec}
# the project in this directory
depguard scan
# another project; UNKNOWN fails too
depguard scan path/to/app --strict
# keep the result as JSON
depguard scan --json > autopsy.json`;
}

const FLAGS: [string, string][] = [
  ['--offline', 'npm cache only, never the network; unrebuildable bodies are UNKNOWN'],
  ['--strict', 'UNKNOWN fails the run too (exit 3)'],
  ['--only <name>', 'examine one package at every install path (repeatable)'],
  ['--json', 'one ScanResult JSON document on stdout, nothing else'],
  ['--all, --verbose', 'list every ALIVE body; show info findings'],
];

const ACTION = `- uses: actions/checkout@v5
- uses: actions/setup-node@v5
  with:
    node-version: 22
- run: npm ci --ignore-scripts     # no install script runs before the gate
- uses: Philotheephilix/kiroween@v0.1.0   # a release tag; pin its commit SHA in production
  with:
    path: .          # directory with package-lock.json
    strict: true     # also fail on UNKNOWN
    # offline: true  # npm cache only
    # args: --only lodash
- run: npm rebuild                 # install scripts, only once the gate has passed`;

const KIRO_MCP = `{
  "mcpServers": {
    "dependency-guard": {
      "command": "depguard",
      "args": ["mcp"],
      "autoApprove": ["autopsy_project", "autopsy_package", "explain_finding"]
    }
  }
}`;

const OTHER_MCP = `{
  "mcpServers": {
    "dependency-guard": {
      "command": "depguard",
      "args": ["mcp"]
    }
  }
}`;

const TOOLS: [string, string][] = [
  ['autopsy_project', 'Every installed package in a project, against its published tarball: the verdict, the counts and each MONSTER, UNKNOWN and scarred body.'],
  ['autopsy_package', 'One package at every install path, with all four organ reports.'],
  ['explain_finding', 'A finding code’s organ, severity, meaning and remedy, from the catalogue.'],
];

function CliPanel({ spec }: { spec: string }) {
  return (
    <div className="panel-grid">
      <div className="panel-text">
        <h3>In a terminal</h3>
        <p>
          Run it in any project with a <code>package-lock.json</code> (or <code>npm-shrinkwrap.json</code>). In a terminal you watch the
          crew work, four organ lights per package; in a pipe you get a plain report that ends in a verdict and a next step.
        </p>
        <p className="warning">
          <strong>Never <code>npx</code> it inside the project you check.</strong> npx puts that project’s{' '}
          <code>node_modules/.bin</code> first on <code>PATH</code>, so a tampered tree could replace the scanner before a byte is
          verified. Install it globally, or run <code>npx --yes {spec}</code> from another directory with an absolute path.{' '}
          <code>npx depguard</code> is a different, unrelated npm package.
        </p>
      </div>
      <div className="panel-code">
        <Snippet title="shell" label="the CLI commands" lang="sh" code={cliCommands(spec)} />
        <dl className="flags">
          {FLAGS.map(([flag, meaning]) => (
            <div key={flag}>
              <dt>
                <code>{flag}</code>
              </dt>
              <dd>{meaning}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

function ActionPanel() {
  return (
    <div className="panel-grid">
      <div className="panel-text">
        <h3>As a CI gate</h3>
        <p>
          The composite action builds the CLI from its own source, fails the job on a MONSTER, writes <code>::error</code> annotations
          for critical findings and adds an autopsy table to the job summary.
        </p>
        <p>
          Install with <code>--ignore-scripts</code> before the gate and rebuild after it: once an install script has run on a runner, no
          later step on it can be fully trusted. Inputs reach the script through <code>env</code>, never through{' '}
          <code>{'${{ }}'}</code> interpolation, and node runs without <code>NODE_OPTIONS</code>, <code>NODE_PATH</code> or preload
          libraries an earlier step may have exported.
        </p>
        <p className="panel-link">
          <a href={repoFile('action.yml')}>action.yml</a>
        </p>
      </div>
      <div className="panel-code">
        <Snippet title=".github/workflows/ci.yml (steps)" label="the GitHub Action steps" lang="yaml" code={ACTION} />
      </div>
    </div>
  );
}

function McpPanel({ spec }: { spec: string }) {
  return (
    <div className="panel-grid">
      <div className="panel-text">
        <h3>For agents, over MCP</h3>
        <p>
          <code>depguard mcp</code> serves the autopsy over the Model Context Protocol (stdio), so an agent can check a dependency
          before it trusts it. All three tools are read-only, and everything they quote from a package is fenced as untrusted data.
        </p>
        <p>
          Install it first with <code>npm i -g {spec}</code>. Do not launch the server with <code>npx</code>: the client starts it in
          the workspace, where npx would run whatever that workspace’s <code>node_modules/.bin</code> holds.
        </p>
        <dl className="tools">
          {TOOLS.map(([name, text]) => (
            <div key={name}>
              <dt>
                <code>{name}</code>
              </dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="panel-code">
        <Snippet title="Kiro: .kiro/settings/mcp.json in your project" label="the Kiro MCP configuration for your project" lang="json" code={KIRO_MCP} />
        <p className="snippet-note">
          This repository’s own <a href={repoFile('.kiro/settings/mcp.json')}>.kiro/settings/mcp.json</a> is for developing Dependency
          Guard: it runs the local build (<code>node cli/dist/cli.js mcp</code>) instead of the global <code>depguard</code>.
        </p>
        <Snippet title="Other MCP clients" label="the generic MCP configuration" lang="json" code={OTHER_MCP} />
      </div>
    </div>
  );
}

function PowerPanel({ spec }: { spec: string }) {
  return (
    <div className="panel-grid">
      <div className="panel-text">
        <h3>As a Kiro power</h3>
        <ol className="steps">
          <li>
            Open the <strong>Powers</strong> panel in Kiro and choose <strong>Add Custom Power</strong>.
          </li>
          <li>
            Choose <strong>Import power from a repository URL</strong> and paste the URL. (Or clone the repository and use{' '}
            <strong>Import power from a folder</strong> with <code>kiro-power/</code>.)
          </li>
          <li>
            Ask Kiro whether <code>node_modules</code> has been tampered with.
          </li>
        </ol>
        <p>
          The power adds the MCP server (<code>depguard mcp</code>: install it first with <code>npm i -g {spec}</code>) and an{' '}
          <code>autopsy</code> skill that tells the agent when to run an autopsy, how to read the verdict and what to do about each
          family of findings.
        </p>
        <p className="panel-link">
          <a href={repoTree('kiro-power')}>kiro-power/</a>
        </p>
      </div>
      <div className="panel-code">
        <Snippet title="Power repository URL" label="the Kiro power URL" lang="text" code={POWER_URL} />
        <figure className="tree">
          <figcaption>What the power holds</figcaption>
          <ul>
            <li>
              <code>kiro-power/</code>
              <ul>
                <li>
                  <code>plugin.json</code> <span>name, version, keywords that wake it</span>
                </li>
                <li>
                  <code>mcp.json</code> <span>the dependency-guard MCP server</span>
                </li>
                <li>
                  <code>skills/autopsy/SKILL.md</code> <span>when to run an autopsy and how to read it</span>
                </li>
              </ul>
            </li>
          </ul>
        </figure>
      </div>
    </div>
  );
}

export function WhereItRuns({ version }: { version?: string | undefined }) {
  const spec = packageSpec(version);
  return (
    <Plate
      id="install"
      numeral="IV"
      title="Where It Runs"
      lede={<p>The same autopsy, the same verdicts and the same exit codes in a terminal, in CI, and in the hands of an agent.</p>}
    >
      <Tabs
        label="Ways to run Dependency Guard"
        items={[
          { id: 'cli', title: 'CLI', content: <CliPanel spec={spec} /> },
          { id: 'action', title: 'GitHub Action', content: <ActionPanel /> },
          { id: 'mcp', title: 'MCP · Kiro & others', content: <McpPanel spec={spec} /> },
          { id: 'power', title: 'Kiro power', content: <PowerPanel spec={spec} /> },
        ]}
      />
    </Plate>
  );
}
