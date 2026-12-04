/**
 * The page's words and snippets, kept in one plain module so tests can hold
 * them to the facts (README.md, cli/README.md, cli/src/catalogue.ts, .kiro/,
 * action.yml). Nothing here runs npx inside the project under examination
 * (cli-and-ci Requirement 1.11): npx puts that project's node_modules/.bin
 * first on PATH.
 */
import type { CatalogueEntry, Severity } from './release.ts';
import { BINARY, packageSpec } from './site.ts';

export type Organ = 'byte-diff' | 'script-sniffer' | 'provenance' | 'graph-drift';

export interface Step {
  title: string;
  /** What it reads or produces, set in mono. */
  source: string;
  text: string;
}

/** How a scan runs, in order (cli/src/scan.ts). */
export const STEPS: Step[] = [
  { title: 'Ledger', source: 'package-lock.json', text: 'Names every package and the integrity it was installed with.' },
  { title: 'Reanimate', source: 'npm cache or registry', text: 'Fetches each published tarball and keeps it only if it matches that integrity.' },
  { title: 'Census', source: 'node_modules/', text: 'Reads every installed file, .bin link and symlink.' },
  { title: 'Autopsy', source: '4 organs', text: 'Each organ compares what is installed with the true body.' },
  { title: 'Verdict', source: 'exit code', text: 'ALIVE, MONSTER or UNKNOWN, with an exit code CI can gate on.' },
];

export interface OrganSpec {
  organ: Organ;
  text: string;
  /** One finding the organ raises, with its severity in the CLI's catalogue. */
  example: { code: string; severity: Severity };
}

export const CREW: OrganSpec[] = [
  {
    organ: 'byte-diff',
    text: 'Compares the installed bytes of every file with the true body.',
    example: { code: 'FILE_MODIFIED', severity: 'critical' },
  },
  {
    organ: 'script-sniffer',
    text: 'Finds install scripts stitched in after publication, and altered code that reaches for secrets, shells or the network.',
    example: { code: 'INSTALL_SCRIPT_ADDED', severity: 'critical' },
  },
  {
    organ: 'provenance',
    text: 'Checks registry ECDSA signatures and SLSA provenance, and catches a lockfile integrity forged to match a tampered body.',
    example: { code: 'LEDGER_FORGED', severity: 'critical' },
  },
  {
    organ: 'graph-drift',
    text: 'Compares the shape of node_modules with the lockfile: strays, swapped identities, loose files, .bin links and symlinks.',
    example: { code: 'IDENTITY_SWAP', severity: 'critical' },
  },
];

export type ConsultKind = 'seal' | 'advisories' | 'sarif';

export interface ConsultSpec {
  kind: ConsultKind;
  title: string;
  /** The command or flag that turns it on, set in mono. */
  command: string;
  text: string;
  /** A finding it raises (catalogue organ = kind), or none for an output format. */
  example?: { code: string; severity: Severity };
}

/** Opt-in additions beyond the four organs (README.md "Seal, SARIF and advisories"). */
export const CONSULTS: ConsultSpec[] = [
  {
    kind: 'seal',
    title: 'Seal',
    command: `${BINARY} seal`,
    text: 'Records a trusted install, file by file, with a digest to pin. Later scans hold node_modules to it: git and file: bodies, and the executable bit, included.',
    example: { code: 'SEAL_BROKEN', severity: 'critical' },
  },
  {
    kind: 'advisories',
    title: 'Advisories',
    command: '--advisories',
    text: 'Looks every release up in OSV’s malware advisories, for the one case the crew cannot see: a release that was malicious as published. Sends names and versions only.',
    example: { code: 'KNOWN_MALWARE', severity: 'critical' },
  },
  {
    kind: 'sarif',
    title: 'SARIF',
    command: '--sarif <file>',
    text: 'Writes SARIF 2.1.0 for GitHub code scanning. Each alert lands on the package’s line in package-lock.json, with the file in node_modules beside it.',
  },
];

export type Outcome = 'alive' | 'unverified' | 'monster' | 'error' | 'unknown';

/** The headline verdicts and their exit codes (cli/src/verdict.ts, cli/src/render/report.ts). */
export const VERDICTS: { outcome: Outcome; label: string; exit: number }[] = [
  { outcome: 'alive', label: 'ALIVE', exit: 0 },
  { outcome: 'unverified', label: '? UNVERIFIED', exit: 0 },
  { outcome: 'monster', label: 'MONSTER', exit: 1 },
  { outcome: 'error', label: 'error', exit: 2 },
  { outcome: 'unknown', label: 'UNKNOWN', exit: 3 },
];

/** README.md "Honest limits", shortened. `Backticks` mark code. */
export const LIMITS: { lead: string; text: string }[] = [
  {
    lead: 'Malicious as published.',
    text: 'A typosquat or a hijacked maintainer’s release matches its own hash. The crew catches tampering after publication; `--advisories` catches such a release once an OSV malware advisory names it.',
  },
  {
    lead: 'Code that runs first.',
    text: 'A malicious install script can run before any scan. Gate in CI after `npm ci --ignore-scripts`, and `npm rebuild` only once it passes.',
  },
  {
    lead: 'npm only.',
    text: 'Lockfiles v2 and v3. pnpm, yarn and bun projects are refused with exit 2 rather than misjudged.',
  },
  {
    lead: 'Some corners of node_modules.',
    text: 'Dot entries other than `.bin` and `.store`, Windows cmd-shims, and packages resolved from outside the project are not verified. File modes are checked only against a seal.',
  },
  {
    lead: 'Part of the provenance chain.',
    text: 'It checks registry signatures, SLSA subjects and DSSE signatures, not the Fulcio chain or Rekor inclusion. `npm audit signatures` does.',
  },
  {
    lead: 'No guessing.',
    text: 'A body it cannot fetch (offline cache miss, a registry that needs a login) is UNKNOWN, never a silent pass.',
  },
];

export interface KiroTile {
  path: string;
  /** Repository path the tile links to. */
  href: string;
  items: string[];
}

/** What .kiro/ and kiro-power/ hold (checked against the repository by test/content.test.ts). */
export const KIRO: KiroTile[] = [
  {
    path: '.kiro/specs/',
    href: '.kiro/specs',
    items: ['reanimation-engine', 'autopsy-crew', 'cli-and-ci', 'mcp-server', 'landing-site', 'post-mortem', 'agent-guard'],
  },
  { path: '.kiro/steering/', href: '.kiro/steering', items: ['product', 'tech', 'structure', 'crew-organs'] },
  {
    path: '.kiro/hooks/',
    href: '.kiro/hooks',
    items: ['CLI checks on save', 'autopsy on lockfile save', 'spec drift on stop', 'guard shell commands'],
  },
  { path: '.kiro/agents/', href: '.kiro/agents', items: ['coroner', 'chief-examiner', '4 organ maintainers'] },
  { path: '.kiro/settings/mcp.json', href: '.kiro/settings/mcp.json', items: ['the autopsy MCP server'] },
  { path: 'kiro-power/', href: 'kiro-power', items: ['MCP server', 'autopsy skill'] },
];

/** The hero's command: install globally, then scan the project in the current directory. */
export function heroCommand(version?: string | null): string {
  return `npm i -g ${packageSpec(version)} && ${BINARY} scan`;
}

export function cliCommands(version?: string | null): string {
  const spec = packageSpec(version);
  return `npm i -g ${spec}

# in a project with a package-lock.json
${BINARY} scan
# --strict: UNKNOWN fails the run too
${BINARY} scan --strict path/to/app

# once, without installing: from outside the project
cd ~ && npx --yes ${spec} scan /abs/path/to/project`;
}

/** README.md "CI: GitHub Action", verbatim. */
export const ACTION_STEPS = `- uses: actions/checkout@v5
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

/** A complete workflow around ACTION_STEPS: what the Action tab's Download saves. */
export const ACTION_WORKFLOW = `# .github/workflows/autopsy.yml
name: Autopsy
on: [push, pull_request]
permissions:
  contents: read
jobs:
  autopsy:
    runs-on: ubuntu-latest
    steps:
${ACTION_STEPS.split('\n')
  .map((line) => `      ${line}`)
  .join('\n')}
`;

/** .kiro/settings/mcp.json for the reader's project: the globally installed autopsy, never npx. */
export const MCP_CONFIG = `{
  "mcpServers": {
    "autopsy": {
      "command": "${BINARY}",
      "args": ["mcp"],
      "autoApprove": ["autopsy_project", "autopsy_package", "explain_finding"]
    }
  }
}`;

/** A data: URL, so a snippet downloads as a file with no request and no copy of it in /public. */
export function dataUrl(text: string, type: string): string {
  return `data:${type};charset=utf-8,${encodeURIComponent(text.endsWith('\n') ? text : `${text}\n`)}`;
}

/**
 * The page names finding codes; the built CLI's catalogue is the authority.
 * A code the catalogue lacks, under another organ, or with another severity,
 * fails the build.
 */
export function checkAgainstCatalogue(catalogue: CatalogueEntry[]): void {
  if (catalogue.length === 0) return;
  const byCode = new Map(catalogue.map((entry) => [entry.code, entry]));
  const examples = [...CREW.map(({ organ, example }) => ({ organ: organ as string, example })), ...CONSULTS.flatMap(({ kind, example }) => (example ? [{ organ: kind as string, example }] : []))];
  for (const { organ, example } of examples) {
    const entry = byCode.get(example.code);
    if (!entry) throw new Error(`The card for ${organ} names ${example.code}, which the CLI's finding catalogue does not define`);
    if (entry.organ !== organ) throw new Error(`The page puts ${example.code} under ${organ}; the catalogue says ${entry.organ}`);
    if (entry.severity !== example.severity) {
      throw new Error(`The page shows ${example.code} as ${example.severity}; the catalogue says ${entry.severity}`);
    }
  }
}
