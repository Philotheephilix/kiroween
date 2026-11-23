import { Plate } from '../components/Plate.tsx';
import { Snippet } from '../components/Snippet.tsx';
import { Tabs } from '../components/Tabs.tsx';
import { POWER_URL, repoFile, repoTree } from '../site.ts';

/**
 * Plate IV. Every snippet mirrors a file in the repository: README.md,
 * action.yml, kiro-power/ and cli/src/mcp.ts. The Kiro MCP snippet is the npx
 * form for the reader's own project; this repository's .kiro/settings/mcp.json
 * runs the local build instead, and the panel says so.
 */

const CLI = `# the project in this directory
npx dependency-guard scan
# another project; UNKNOWN fails too
npx dependency-guard scan path/to/app --strict

# install the depguard command, then keep the result as JSON
npm i -g dependency-guard
depguard scan --json > autopsy.json`;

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
- run: npm ci
- uses: Philotheephilix/kiroween@main   # pin a commit SHA in production
  with:
    path: .          # directory with package-lock.json
    strict: true     # also fail on UNKNOWN
    # offline: true  # npm cache only
    # args: --only lodash`;

const KIRO_MCP = `{
  "mcpServers": {
    "dependency-guard": {
      "command": "npx",
      "args": ["-y", "dependency-guard", "mcp"],
      "autoApprove": ["autopsy_project", "autopsy_package", "explain_finding"]
    }
  }
}`;

const OTHER_MCP = `{
  "mcpServers": {
    "dependency-guard": {
      "command": "npx",
      "args": ["-y", "dependency-guard", "mcp"]
    }
  }
}`;

const TOOLS: [string, string][] = [
  ['autopsy_project', 'Every installed package in a project, against its published tarball: the verdict, the counts and each MONSTER, UNKNOWN and scarred body.'],
  ['autopsy_package', 'One package at every install path, with all four organ reports.'],
  ['explain_finding', 'A finding code’s organ, severity, meaning and remedy, from the catalogue.'],
];

function CliPanel() {
  return (
    <div className="panel-grid">
      <div className="panel-text">
        <h3>In a terminal</h3>
        <p>
          Run it in any project with a <code>package-lock.json</code> (or <code>npm-shrinkwrap.json</code>). In a terminal you watch the
          crew work, four organ lights per package; in a pipe you get a plain report that ends in a verdict and a next step.
        </p>
        <p className="warning">
          <strong>Use the full name.</strong> <code>npx depguard</code> runs a different, unrelated npm package; <code>depguard</code>{' '}
          is this tool’s command only after a global install.
        </p>
      </div>
      <div className="panel-code">
        <Snippet title="shell" label="the CLI commands" lang="sh" code={CLI} />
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
          Inputs reach the script through <code>env</code>, never through <code>{'${{ }}'}</code> interpolation. A scan on a developer
          laptop is a convenience; a failing build is the gate.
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

function McpPanel() {
  return (
    <div className="panel-grid">
      <div className="panel-text">
        <h3>For agents, over MCP</h3>
        <p>
          <code>depguard mcp</code> serves the autopsy over the Model Context Protocol (stdio), so an agent can check a dependency
          before it trusts it. All three tools are read-only.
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
          Guard: it runs the local build (<code>node cli/dist/cli.js mcp</code>) instead of <code>npx</code>.
        </p>
        <Snippet title="Other MCP clients" label="the generic MCP configuration" lang="json" code={OTHER_MCP} />
      </div>
    </div>
  );
}

function PowerPanel() {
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
          The power adds the MCP server (<code>npx -y dependency-guard mcp</code>) and an <code>autopsy</code> skill that tells the agent
          when to run an autopsy, how to read the verdict and what to do about each family of findings.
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

export function WhereItRuns() {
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
          { id: 'cli', title: 'CLI', content: <CliPanel /> },
          { id: 'action', title: 'GitHub Action', content: <ActionPanel /> },
          { id: 'mcp', title: 'MCP · Kiro & others', content: <McpPanel /> },
          { id: 'power', title: 'Kiro power', content: <PowerPanel /> },
        ]}
      />
    </Plate>
  );
}
