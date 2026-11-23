# Dependency Guard

**Is the code in `node_modules` still the code that was published?**

`npm install` checks a tarball's integrity once, at download time. After that, nothing re-checks `node_modules`. One appended line, or a stitched-in `postinstall`, runs on every build until someone deletes the folder.

Dependency Guard rebuilds every installed package from its published sources (the *true body*). An autopsy crew then rules each copy on disk **ALIVE** (it matches what was published) or a **MONSTER** (something was stitched in after publication).

## 30-second demo

```sh
npx dependency-guard scan          # in any project with a package-lock.json
```

The tamper demo, from a clone. It runs a clean install, then appends one line to `node_modules/is-odd/index.js` and scans again:

```sh
npm --prefix cli ci && npm --prefix cli run build
bash cli/scripts/demo.sh
```

The clean scan is ALIVE (exit 0). After the tamper, the scan prints this and exits 1:

```
⚰  Dependency Guard 0.1.0 · autopsy of /tmp/tmp.xfEFZIbl4e/depguard-demo
   ledger package-lock.json (v3) · 2 bodies · online

☠ MONSTER  is-odd@3.0.1  node_modules/is-odd
   ✗ byte-diff       index.js altered after publication (+1 −0)
       ✗ FILE_MODIFIED index.js altered after publication (+1 −0)
         + // MALICIOUS: steal env
   ✓ script-sniffer  no install scripts stitched in
   ✓ provenance      registry signature verified
   ✓ graph-drift     matches the ledger

✓ ALIVE    is-number@6.0.0  node_modules/is-number

────────────────────────────────────────────────────────
VERDICT ☠ MONSTER · 1 monster · 1 alive · 0 unknown · 2 examined in 0.15s
Something was stitched into node_modules after publication. Reinstall with `npm ci` and find out how it got there.
```

## How it works

```
 dead sources
 lockfile integrity ──┐
 npm cache/registry ──┼──▶ true body ─────────┐
 signature + SLSA   ──┘    (verified tarball) │     autopsy crew            vote
                                              ├──▶  byte-diff       ──┐
 node_modules/<pkg> ─────▶ installed body ────┘     script-sniffer  ──┼──▶  ALIVE
                                                    provenance      ──┤     MONSTER
                                                    graph-drift     ──┘     UNKNOWN
```

1. **Dead sources.** The lockfile's integrity (the *ledger*) names the tarball. The bytes come from the npm cache or the registry and are accepted only if they verify. The registry's ECDSA signature and any SLSA provenance must vouch for that same integrity.
2. **The crew.** Four independent examiners each answer one question:
   - `byte-diff`: do the installed files match the true body, byte for byte?
   - `script-sniffer`: was an install script stitched in, and does altered code reach for secrets, shells or the network?
   - `provenance`: does the registry's signature vouch for this integrity, and does SLSA provenance bind to this exact tarball?
   - `graph-drift`: does the installed graph match the lockfile (strays, version drift, swapped identities)?
3. **The vote.** One critical finding from any organ makes a **MONSTER**. A body that cannot be rebuilt is **UNKNOWN**, never a silent pass (`--strict` fails on it). Otherwise it is **ALIVE**.

Patch-package patches, native builds, esbuild's binary hard-link and npm's own shebang fix are recognised and reported as scars, not as tampering.

## Install

Node.js 22 or newer.

```sh
npx dependency-guard scan        # run without installing
npm i -g dependency-guard        # then: depguard scan
```

The project site also serves the packed tarball, with its version, size and sha512 SRI: `npm i -g https://philotheephilix.github.io/kiroween/downloads/dependency-guard-latest.tgz`.

> `npx depguard` runs a different, unrelated npm package. Use `npx dependency-guard`. `depguard` is this tool's command only after a global install.

## Use

```sh
depguard scan [dir]       # autopsy of dir (default: .)
  --offline               # npm cache only, no network; unrebuildable bodies are UNKNOWN
  --strict                # UNKNOWN fails too (exit 3)
  --only <name>           # examine one package (repeatable)
  --json                  # one ScanResult JSON document on stdout
  --all --verbose         # list every ALIVE body; show info findings
```

Exit codes: `0` ALIVE · `1` MONSTER · `2` error · `3` UNKNOWN under `--strict`. More in [`cli/README.md`](cli/README.md).

## CI: GitHub Action

```yaml
- uses: actions/checkout@v5
- uses: actions/setup-node@v5
  with:
    node-version: 22
- run: npm ci
- uses: Philotheephilix/kiroween@main   # pin a commit SHA in production
  with:
    path: .          # directory with package-lock.json
    strict: true     # also fail on UNKNOWN
    # offline: true  # npm cache only
    # args: --only lodash
```

The action builds the CLI from its own source, fails the job on a MONSTER, writes `::error` annotations for critical findings and adds an autopsy table to the job summary. Inputs reach the script through `env`, never through `${{ }}` interpolation.

## MCP and Kiro

`depguard mcp` serves the autopsy over the Model Context Protocol (stdio). It has three read-only tools: `autopsy_project`, `autopsy_package` and `explain_finding`.

- **In this repository**, Kiro picks up [`.kiro/settings/mcp.json`](.kiro/settings/mcp.json), which runs `node cli/dist/cli.js mcp`. Build the CLI first.
- **In any project**, install the Kiro power in [`kiro-power/`](kiro-power). Open the Powers panel, choose **Add Custom Power**, then **Import power from a repository URL** with `https://github.com/Philotheephilix/kiroween/tree/main/kiro-power`, or **Import power from a folder**. The power adds the MCP server (`npx -y dependency-guard mcp`) and an `autopsy` skill.
- **Other MCP clients:**
  ```json
  { "mcpServers": { "dependency-guard": { "command": "npx", "args": ["-y", "dependency-guard", "mcp"] } } }
  ```

## Finding codes

Every finding has a stable code, an organ and a severity. The catalogue is the table in [`.kiro/specs/autopsy-crew/design.md`](.kiro/specs/autopsy-crew/design.md), mirrored with remedies in [`cli/src/catalogue.ts`](cli/src/catalogue.ts), and the MCP tool `explain_finding` answers from it. A test fails if the two disagree.

## Honest limits

- A package that is malicious **as published** (typosquat, hijacked maintainer) matches its own hash. Dependency Guard catches post-publication tampering, not upstream evil.
- A scan triggered by `postinstall` is a convenience: a malicious package can run first. CI is the trustworthy gate.
- npm only (lockfile v2/v3). Yarn and pnpm layouts are out of scope.
- The provenance organ checks the registry signature, the SLSA subject digest and the DSSE signature. It does not check the Fulcio certificate chain or Rekor inclusion. `npm audit signatures` does.
- Install scripts may legitimately grow files (native builds). These are reported as scars, not hidden.

## Repository layout

```
.kiro/               specs, steering, hooks, custom agents, MCP settings
cli/                 the npm package dependency-guard (binary: depguard)
  src/               engine (sri, tarball, lockfile, disk, cache, registry, reanimate, patches),
                     crew/ (the four organs), verdict, scan, render/, mcp, cli
  test/              unit tests; test/properties/ holds the property-based tests
  scripts/demo.sh    the live tamper demo
web/                 landing site and downloads (Next.js static export)
kiro-power/          Kiro power: MCP server + autopsy skill
action.yml           GitHub Action (composite)
.github/workflows/   CI (tests, tamper e2e, dogfood, site build) and Pages deploy
```

## Development

```sh
cd cli
npm ci
npm run typecheck
npm test                          # DEPGUARD_OFFLINE_TESTS=1 skips the registry tests
npm run build                     # dist/cli.js
DEMO_NONINTERACTIVE=1 bash scripts/demo.sh
```

The runtime has exactly one dependency (`diff`). SRI, tar parsing, npm-cache lookup, registry access, signature checks and the MCP server are implemented in-house.

## How Kiro is used

An index of what is in `.kiro/` and the files that tie it to the code:

| What | Where |
|---|---|
| Specs: requirements in EARS form, designs with numbered correctness properties, tasks linked to requirements | [`.kiro/specs/`](.kiro/specs): `reanimation-engine`, `autopsy-crew`, `cli-and-ci`, `mcp-server`, `landing-site` |
| Property-based tests, each naming the spec property it checks (`// Feature: <spec>, Property N`) | [`cli/test/properties/`](cli/test/properties) |
| Spec ↔ code check: the catalogue table in the autopsy-crew design must equal `catalogue.ts` | [`cli/test/crew/catalogue.test.ts`](cli/test/crew/catalogue.test.ts) |
| Steering: product, tech, structure, plus organ rules scoped to the crew sources (`fileMatch`) | [`.kiro/steering/`](.kiro/steering) |
| Hooks: CLI typecheck + tests on save, an autopsy when a lockfile is saved, a spec-drift check when the agent stops | [`.kiro/hooks/`](.kiro/hooks) |
| Custom agents: `coroner` (read-only, runs autopsies over MCP) and one maintainer per organ, each allowed to write only its organ and its tests | [`.kiro/agents/`](.kiro/agents) |
| MCP server settings for this workspace | [`.kiro/settings/mcp.json`](.kiro/settings/mcp.json) |
| Kiro power (Agent Plugins format): MCP server + `autopsy` skill | [`kiro-power/`](kiro-power) |

## License

[MIT](LICENSE)
