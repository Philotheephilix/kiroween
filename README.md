# Autopsy

> **Kiroween 2026 · Frankenstein category** · [Live site](https://philotheephilix.github.io/kiroween/) · [MIT](LICENSE)

**Is the code in `node_modules` still the code that was published?**

`npm install` checks a tarball's integrity once, at download time. After that, nothing re-checks `node_modules`. One appended line, or a stitched-in `postinstall`, runs on every build until someone deletes the folder.

Autopsy, an autopsy for `node_modules`, rebuilds every installed package from its published sources (the *true body*). An autopsy crew then rules each copy on disk **ALIVE** (it matches what was published) or a **MONSTER** (something was stitched in after publication).

## At a glance

| | |
|---|---|
| **Problem** | Your lockfile verifies the download. Nothing verifies what is on your disk now. |
| **What it does** | Rebuilds each installed npm package from its verified published tarball and compares it with `node_modules`: four examiners vote ALIVE, MONSTER or UNKNOWN; a MONSTER exits 1. |
| **Try it** | `npm i -g autopsy-cli@0.1.0` (not on npm yet: [install from a clone](#install)), then `autopsy scan` in a project with a `package-lock.json` (never `npx` from inside the project: [why](#install)), or the [tamper demo](#30-second-demo) from a clone. |
| **Runs in** | A terminal, CI (a GitHub Action, with SARIF for code scanning), any MCP client, Kiro (MCP settings and a Kiro power), and as an agent hook in Kiro and Claude Code that checks `node_modules` before the agent runs project code ([agent guard](#agent-guard)). |
| **Beyond the crew** | `autopsy seal` records a trusted install and `--against` holds `node_modules` to it (git and `file:` bodies, file modes); `--advisories` looks every release up in OSV's malware advisories; `--sarif` writes alerts for GitHub code scanning ([more](#seal-sarif-and-advisories)). |
| **Frankenstein fit** | It stitches dead sources into a true body, and the tool is itself stitched from parts never meant to meet ([below](#why-it-is-a-frankenstein)). |
| **Built with Kiro** | Seven specs (EARS requirements, designs with numbered correctness properties, tasks), steering, hooks, custom agents, MCP settings and a power ([how](#how-kiro-is-used)). |
| **Limits** | Catches tampering *after* publication. A release malicious as published is caught only when an OSV malware advisory names it (`--advisories`). npm lockfiles only ([all limits](#honest-limits)). |

## Why it is a Frankenstein

The product is the theme. Autopsy stitches a true body together from dead sources (the lockfile's integrity, the tarball from the npm cache or the registry, the registry's signature and SLSA provenance) and lays it beside the body in `node_modules`. The tool is stitched the same way, from parts that were never meant to work together: npm's lockfile ledger, npm's cacache content store, registry tarballs opened by a hand-written tar reader, the registry's ECDSA keys, Sigstore DSSE envelopes carrying in-toto SLSA statements, an MCP server, a GitHub Action and a Kiro power, on one runtime dependency. The irony is deliberate: the product calls anything stitched in after publication a monster, while the category rewards the stitching.

## 30-second demo

```sh
npm i -g autopsy-cli@0.1.0 && autopsy scan    # in any project with a package-lock.json
```

The tamper demo, from a clone. It runs a clean install, then appends one line to `node_modules/is-odd/index.js` and scans again:

```sh
npm --prefix cli ci && npm --prefix cli run build
bash cli/scripts/demo.sh
```

The clean scan is ALIVE (exit 0). After the tamper, the scan prints this and exits 1:

```
⚰  Autopsy 0.1.0 · examining /tmp/tmp.xfEFZIbl4e/autopsy-demo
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
   - `graph-drift`: does the installed graph match the lockfile (strays, version drift, swapped identities), and is everything else Node could load from `node_modules` (loose files, folders without a `package.json`, `.bin` links, workspace links) accounted for?
3. **The vote.** One critical finding from any organ makes a **MONSTER**. A body that cannot be rebuilt is **UNKNOWN**, never a silent pass (`--strict` fails on it). Otherwise it is **ALIVE**.

Patch-package patches and esbuild's binary hard-link are recognised and reported as scars (warn), not as tampering. Files grown by native builds (`FILE_GROWN`) and npm's own shebang fix are recorded as info: never condemned, and shown only with `--verbose`.

## Install

Node.js 22 or newer.

```sh
npm i -g autopsy-cli@0.1.0                                      # then, in a project: autopsy scan
cd ~ && npx --yes autopsy-cli@0.1.0 scan /abs/path/to/project   # without installing
```

> Never run `npx autopsy-cli` from inside the project you are checking. npx puts that project's `node_modules/.bin` first on `PATH`, so a tampered `node_modules` could replace the scanner, or the `node` its shebang asks for, before a single byte is verified. Run it from a neutral directory with an absolute path, or install it globally. Autopsy refuses (exit 2) when it sees that node, itself, or a `node` on `PATH` lives in the `node_modules` it is about to examine.

The project site also serves the packed tarball, with its version, size and sha512 SRI: `npm i -g https://philotheephilix.github.io/kiroween/downloads/autopsy-cli-latest.tgz`.

> Until `autopsy-cli@0.1.0` is published on npm (`npm view autopsy-cli` answers E404 until then), both commands above fail with E404. Install it from a clone instead: `git clone https://github.com/Philotheephilix/kiroween && cd kiroween/cli && npm ci && npm i -g "$(npm pack --silent | tail -n 1)"`.

> `npx autopsy` runs a different, unrelated npm package. Use `npx --yes autopsy-cli@0.1.0`. `autopsy` is this tool's command only after a global install.

## Use

```sh
autopsy scan [dir]       # examine dir (default: .)
  --offline               # npm cache only, no network; unrebuildable bodies are UNKNOWN
  --strict                # UNKNOWN fails too (exit 3)
  --only <name>           # examine one package (repeatable)
  --json                  # one ScanResult JSON document on stdout
  --all --verbose         # list every ALIVE body; show info findings
  --sarif <file>          # also write SARIF 2.1.0 for GitHub code scanning
  --against <seal>        # also hold node_modules to a seal (see below)
  --seal-digest <sri>     #   and refuse a seal whose digest is not this one
  --advisories            # also look releases up in OSV's malware advisories
autopsy seal [dir]       # scan, then record the trusted install in autopsy.seal.json
  --out <file>            # write the seal somewhere else
autopsy guard            # agent hook: reads a PreToolUse/PostToolUse event on stdin (see Agent guard)
autopsy shim install     # node/npm/npx wrappers that verify node_modules first (see Agent guard)
```

Exit codes: `0` no MONSTER (`? UNVERIFIED` when some bodies are UNKNOWN) · `1` MONSTER · `2` error · `3` UNKNOWN (under `--strict`, or when nothing could be verified). More in [`cli/README.md`](cli/README.md).

## Seal, SARIF and advisories

Three opt-in additions. The four organs and their vote are unchanged: the seal and the advisories run after them as *consultants* and vote the same way (one critical finding makes a MONSTER). A consultant never acquits: a body the crew could not verify stays UNKNOWN.

**The seal** records a trusted install, file by file, so a later scan can hold `node_modules` to it. It covers what the crew cannot compare with a published body (git, `file:` and vendored tarballs) and what it does not compare at all (the executable bit).

```sh
autopsy seal                      # refuses a MONSTER; prints the digest to pin
⚱  Sealed 3 bodies into autopsy.seal.json
   digest sha512-mBs1…Kw==
   later: autopsy scan --against autopsy.seal.json --seal-digest sha512-mBs1…Kw==

autopsy scan --against autopsy.seal.json --seal-digest sha512-mBs1…Kw==
```

A changed file is `SEAL_BROKEN` (critical, with the changed, added and removed files), a mode change alone is `SEAL_MODE_CHANGED`, and a body the seal does not know is `SEAL_UNSEALED` or `SEAL_STALE` (warn). A body with no published body for its new version (git, `file:`, a link, a version the registry it names never published, or bundled inside one of those) whose version changed since the seal is still compared: changed files are `SEAL_BROKEN`, because nothing else can vouch for them. A seal edited by hand no longer matches its digest and is refused (exit 2). Commit the seal and pin its digest in CI, so that whoever can rewrite `node_modules` and the seal in one checkout still cannot pass. Seal the install the way CI will scan it (`npm ci --ignore-scripts && autopsy seal`, on the same OS): files written by install scripts or native builds are part of what the seal records, so a seal made after a full `npm ci` breaks on a CI install without them.

**Advisories.** `--advisories` sends the name and version of every package from the public npm registry (nothing else; packages the lockfile resolves from a private registry are never sent) to [OSV](https://osv.dev), in batches, and condemns a release that a malware advisory (`MAL-…`) names with `KNOWN_MALWARE`. That is the one case the crew cannot see: a release malicious as published matches its own hash, signature and provenance. Ordinary CVEs are not findings: that is `npm audit`'s job. Packages that are not looked up are counted in the report. A run that could look nothing up at all is refused (exit 2). If OSV cannot be reached, the scan fails (exit 2) rather than passing silently. `AUTOPSY_OSV_URL` points it at a mirror, and `AUTOPSY_ADVISORY_REGISTRIES` (comma-separated) names a registry that mirrors registry.npmjs.org, so its packages are looked up too: a host (`npm.example`, or `npm.example:8443` for another port) or, on a server that also hosts private packages, the proxy repository's URL prefix (`https://nexus.example/repository/npm-proxy/`). A stray (installed, but not in the lockfile) is looked up by the name and version it claims, so its name is sent, unless it sits in a private package's folder.

**SARIF.** `--sarif <file>` writes one SARIF 2.1.0 document: a rule per finding code, a result per critical or warn finding and per UNKNOWN body. Each alert lands on the package's line in `package-lock.json` (the one piece of the evidence that is in the repository), with the file in `node_modules` as a related location.

## CI: GitHub Action

```yaml
- uses: actions/checkout@v5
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
- run: npm rebuild                 # install scripts, only once the gate has passed
```

With code scanning, a pinned seal and advisories:

```yaml
- uses: Philotheephilix/kiroween@v0.1.0
  id: autopsy
  with:
    sarif: true                      # writes $RUNNER_TEMP/autopsy.sarif
    against: autopsy.seal.json      # a committed seal
    seal-digest: sha512-mBs1…Kw==    # the digest autopsy seal printed
    advisories: true                 # OSV malware advisories (sends names and versions)
- if: always() && steps.autopsy.outputs.sarif != ''
  uses: github/codeql-action/upload-sarif@v4   # needs permissions: security-events: write
  with:
    sarif_file: ${{ steps.autopsy.outputs.sarif }}
```

The action builds the CLI from its own source, fails the job on a MONSTER, writes `::error` annotations for critical findings and adds an autopsy table to the job summary. Inputs reach the script through `env`, never through `${{ }}` interpolation, and node runs without `NODE_OPTIONS`, `NODE_PATH` or preload libraries that an earlier step may have exported. Install with `--ignore-scripts` before the gate: once an install script has run on a runner, no later step on that runner can be fully trusted, this one included.

## MCP and Kiro

`autopsy mcp` serves the autopsy over the Model Context Protocol (stdio). It has three read-only tools: `autopsy_project`, `autopsy_package` and `explain_finding`.

- **In this repository**, Kiro picks up [`.kiro/settings/mcp.json`](.kiro/settings/mcp.json), which runs `node cli/dist/cli.js mcp`. Build the CLI first.
- **In any project**, install the Kiro power in [`kiro-power/`](kiro-power). Open the Powers panel, choose **Add Custom Power**, then **Import power from a repository URL** with `https://github.com/Philotheephilix/kiroween/tree/main/kiro-power`, or **Import power from a folder**. The power adds the MCP server (`autopsy mcp`: install it first with `npm i -g autopsy-cli@0.1.0`) and an `autopsy` skill.
- **Other MCP clients:**
  ```json
  { "mcpServers": { "autopsy": { "command": "autopsy", "args": ["mcp"] } } }
  ```
  after `npm i -g autopsy-cli@0.1.0`. Do not launch it with `npx` from the workspace: the client starts it there, and npx would run whatever that workspace's `node_modules/.bin` holds.

## Agent guard

**Verify what's installed, before it runs.** `autopsy guard` is a hook for AI agents. Before the agent runs a shell command that executes project code (`npm test`, `npm run`, `npx`, `node file.js`, `vitest`, `next`, anything in `node_modules/.bin`, …), it verifies `node_modules` and blocks the command (exit 2) if a package was tampered with after publication, telling the agent which package, which finding, one fenced line of evidence and the remedy. npm installs get `--ignore-scripts` (rewritten in place for Kiro CLI 3.4+ and Claude Code) and are verified once they finish. `ls`, `git`, `cat` and the rest pass at once, silently.

**Runtime shims** cover what a command line hides: `make test`, `./run.sh`, `bash scripts/x.sh`, a husky git hook, any `#!/usr/bin/env node` script. `autopsy shim install` writes POSIX `sh` wrappers named `node`, `npm`, `npx`, `yarn`, `pnpm`, `corepack`, `bun`, … (for each tool found on PATH) into a private folder, `~/.autopsy/shims` (mode 0700). Put first on PATH, a shim finds the real tool after its own folder; in an npm project it first runs `autopsy shim check` (an absolute `node` on Autopsy's own `dist/cli.js`, never project code), which verifies `node_modules` with the guard's speed cache, the npm cache and the registry. A MONSTER is refused with the guard's message and exit **126**; the tool never starts. An ALIVE project is exported as `AUTOPSY_SHIM_VERIFIED`, so the `node` processes a test runner or npm spawns for the same project run at once: one check per command tree, about 0.2 s with a warm cache on an 818-package tree. Outside an npm project a shim costs a few milliseconds. A failed check runs the tool with a warning (`AUTOPSY_SHIM_FAIL_CLOSED=1` refuses instead); `AUTOPSY_SHIM_BYPASS=1` skips it.

How the shim folder gets on the agent's PATH:
- **Claude Code**: a SessionStart hook, `autopsy shim session-start`, installs the shims and appends `export PATH="<shims>:${PATH#<shims>:}"` to `$CLAUDE_ENV_FILE`, which Claude Code runs before every Bash command.
- **Kiro CLI V3** has no documented way to set the agent shell's environment (agent `env` is for MCP servers), so `autopsy guard --event pre --shim` installs the shims and rewrites each shell command to start with that same `export PATH=…;` line, as `updatedInput` with `permissionDecision: "ask"`, which keeps whatever permission prompt the call would have shown and never approves it. Kiro may show its confirmation for a rewritten command even when shell commands are trusted, so only commands that may run code get the prefix: read-only ones (`ls`, `cat`, `grep`, `find` without `-exec`, `git status`/`diff`/`log`, `sed -n 1,80p`, …) are left as they are. In Claude Code the env-file route rewrites nothing, so it adds no prompts at all.

**After every shell command**, the PostToolUse hook fingerprints `node_modules` again (one `lstat` per entry, about 0.1 s for 30,000; trees beyond `--watch-limit`, 100,000 entries by default, are skipped) and compares it with the fingerprint the PreToolUse hook took just before. Unchanged: silent. Changed: verified, and a MONSTER is reported (exit 2) naming the command that changed it, the tampered package and file, and the remedy; a change that is still ALIVE is one line for the agent. Kiro shows PostToolUse output to the user only, so the report is also kept for the agent: the next shell command of the session (any command) is held once with the report and the note that it did not run, unless the tree changed since. Claude Code shows the PostToolUse report to the model directly and gets no held command.

Kiro (`.kiro/hooks/autopsy-guard.json`, after `npm i -g autopsy-cli@0.1.0`; this repository ships its own in [`.kiro/hooks/guard-shell-commands.json`](.kiro/hooks/guard-shell-commands.json), which runs the local build):

```json
{
  "version": "v1",
  "hooks": [
    { "name": "Autopsy guard", "trigger": "PreToolUse", "matcher": "shell",
      "action": { "type": "command", "command": "autopsy guard --event pre --shim" }, "timeout": 120 },
    { "name": "Autopsy guard after shell commands", "trigger": "PostToolUse", "matcher": "shell",
      "action": { "type": "command", "command": "autopsy guard --event post" }, "timeout": 120 }
  ]
}
```

Claude Code (`.claude/settings.json`). This repository ships one that runs its own build (`node "$CLAUDE_PROJECT_DIR/cli/dist/cli.js" …`; build the CLI first). In your projects, after `npm i -g autopsy-cli@0.1.0`:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "autopsy shim session-start", "timeout": 30 }] }],
    "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "autopsy guard --event pre", "timeout": 120 }] }],
    "PostToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "autopsy guard --event post", "timeout": 120 }] }]
  }
}
```

Anywhere else (a terminal, CI): `eval "$(autopsy shim install --print-path)"`. `autopsy shim status` says what is wrapped and where the folder sits on PATH; `autopsy shim uninstall` removes only what it wrote.

- **It fails open.** When the guard itself cannot decide (an unreadable event, a bug), it warns and exits 1, and the command runs: a broken hook must not lock the agent out of its shell. `--fail-closed` blocks instead. An UNKNOWN body is a warning too; `--strict` blocks.
- **The speed cache is a shortcut, not a security boundary.** An ALIVE verdict is reused while the lockfile and the size, mode and times (mtime, ctime) of every file in `node_modules` are unchanged, for at most `--max-age` seconds (default 600). Any write moves a file's ctime, but a changed clock or a disk rewritten underneath can forge times. MONSTER and UNKNOWN are never cached.
- **The rewrite does not approve the command.** The host's own permission check still applies to the rewritten install or the shim prefix, unless `--allow-rewrite` (installs only). In Kiro, permission rules are matched per sub-command, so a rule that pre-approves `npm *` does not cover the added `export PATH=…`: such a session may see a prompt for it. Read-only commands are never prefixed, so the prompt appears only for commands that may run code.
- **A shim is defence in depth, not a sandbox.** A binary called by its absolute path (`/usr/bin/node`, `$NODE`, `process.execPath`) never meets it; `AUTOPSY_SHIM_BYPASS` and `AUTOPSY_SHIM_VERIFIED` are ordinary environment variables; inside `npm run`, npm puts `node_modules/.bin` ahead of PATH (a planted `.bin/node` is caught by the check that ran before, as `BIN_LINK_HIJACKED`). None of this replaces the CI gate. More in [`cli/README.md`](cli/README.md#agent-guard).

## Finding codes

Every finding has a stable code, an organ and a severity. One `critical` finding makes a MONSTER; `warn` is a scar (suspicious but explainable); `info` is context. The full catalogue, with meaning and remedy, is the table in [`.kiro/specs/autopsy-crew/design.md`](.kiro/specs/autopsy-crew/design.md), mirrored in [`cli/src/catalogue.ts`](cli/src/catalogue.ts); a test fails if the two disagree, and the MCP tool `explain_finding` answers from it.

| Organ | critical | warn | info |
|---|---|---|---|
| `byte-diff` | `FILE_MODIFIED`, `FILE_ADDED`, `FILE_REPLACED_BY_SYMLINK`, `FILE_REPLACED_BY_SPECIAL`, `LEDGER_BODY_MISMATCH` | `FILE_ADDED_DATA`, `FILE_MISSING`, `PATCHED`, `TRANSPLANT`, `CACHE_POISONED` | `FILE_GROWN`, `NPM_BIN_SHEBANG_FIXED`, `NO_BODY` |
| `script-sniffer` | `INSTALL_SCRIPT_ADDED`, `INSTALL_SCRIPT_CHANGED` (both warn for `prepare` scripts), `IMPLICIT_INSTALL_SCRIPT` | `INSTALL_SCRIPT_REMOVED`, `SUSPICIOUS_CAPABILITY`, `MANIFEST_UNREADABLE` | `INSTALL_SCRIPT_PUBLISHED` |
| `provenance` | `SIGNATURE_INVALID`, `LEDGER_FORGED`, `PROVENANCE_MISMATCH`, `PROVENANCE_SIGNATURE_INVALID` | `SIGNATURE_UNKNOWN_KEY`, `SIGNATURE_KEY_EXPIRED`, `VERSION_UNPUBLISHED`, `ATTESTATION_UNAVAILABLE`, `REGISTRY_UNREACHABLE` | `SIGNATURE_VERIFIED`, `UNSIGNED`, `PROVENANCE_VERIFIED` |
| `graph-drift` | `IDENTITY_SWAP`, `INTEGRITY_AMBIGUOUS`, `BUNDLE_FORGED`, `LINK_FORGED`, `LOOSE_FILE`, `UNLISTED_DIRECTORY`, `BIN_LINK_HIJACKED`, `LINK_RETARGETED`, `PACKAGE_DIR_SYMLINK`, `SHADOW_MODULE` | `STRAY_PACKAGE`, `VERSION_DRIFT`, `NO_INTEGRITY_RECORDED`, `INSECURE_RESOLVED` | `NON_REGISTRY_SOURCE` |
| `seal` (`--against`) | `SEAL_BROKEN` | `SEAL_MODE_CHANGED`, `SEAL_STALE`, `SEAL_UNSEALED` | `SEAL_INTACT` |
| `advisories` (`--advisories`) | `KNOWN_MALWARE` | | |
| any organ | | `ORGAN_ERROR` (the organ abstains) | |

Besides comparing each package with its true body, graph-drift takes a census of every `node_modules` folder, at every depth, so nothing Node can `require()` goes unexamined, and it unmasks lockfile flags forged to hide a package from verification:

| Code | What lies there |
|---|---|
| `LOOSE_FILE` | A file, FIFO, socket or device among the packages (`node_modules/is-number.js` answers `require('is-number')`), or a package folder swapped for a file |
| `UNLISTED_DIRECTORY` | A folder with no `package.json` that the lockfile does not record |
| `BIN_LINK_HIJACKED` | A `.bin` entry that is not a link to the bin an installed package declares (POSIX only) |
| `LINK_RETARGETED` | A workspace, `file:` or linked-strategy link pointing anywhere but where the lockfile says |
| `PACKAGE_DIR_SYMLINK` | A package, scope, own `node_modules` or `.bin` folder that is an unrecorded symlink |
| `SHADOW_MODULE` | A `node_modules` folder inside a package's own files holding entries the true body lacks |
| `BUNDLE_FORGED` | An `inBundle` lockfile flag no bundling package vouches for |
| `LINK_FORGED` | A `link: true` lockfile entry that records a registry tarball or an integrity, over a real folder |
| `INTEGRITY_AMBIGUOUS` | A lockfile entry pinned to several different hashes of one algorithm (a decoy hash) |

## Honest limits

- **Malicious as published.** A typosquat or a hijacked maintainer's release matches its own hash. The crew catches post-publication tampering, not upstream evil. `--advisories` catches such a release only once an OSV malware advisory names it.
- **Code that runs first.** A scan triggered by `postinstall` is a convenience: a malicious package can run before it. CI is the trustworthy gate, and only when nothing ran before it: run `npm ci --ignore-scripts` before the gate and `npm rebuild` after it. Once an install script has run on a runner, no later step on that runner can be fully trusted, the gate included.
- **npm only.** Lockfile v2/v3, with npm's hoisted or linked (`--install-strategy=linked`, `node_modules/.store`) layout. A pnpm, yarn or bun project (its lockfile and no `package-lock.json`), or a `node_modules` laid out by pnpm, yarn berry or bun, is refused with exit 2 rather than misjudged.
- **Dot entries.** Dot entries of `node_modules` other than `.bin` and `.store` (`.package-lock.json`, `.cache`, `.vite`, generated `node_modules/.prisma`) are not verified, though Node can still `require('.prisma/client')`.
- **Windows shims.** `.bin` entries are checked on POSIX only: the cmd-shims npm writes on Windows are not verified.
- **Only the project's `node_modules`.** Packages Node would resolve from outside it (a parent directory's `node_modules`, `NODE_PATH`, global folders) are out of scope.
- **Bytes, not modes.** The crew compares files by content (sha512 and size), not by mode. A seal records the executable bit, so `--against` catches a mode change since the seal.
- **Offline is not a guess.** With `--offline`, a body missing from the npm cache is UNKNOWN. That includes a package whose installed version drifted from the lockfile to a version the cache does not hold.
- **Registries that need a login** are not supported: their bodies are UNKNOWN.
- **Part of the provenance chain.** The provenance organ checks the registry signature, the SLSA subject digest and the DSSE signature. It does not check the Fulcio certificate chain or Rekor inclusion. `npm audit signatures` does.
- **Files grown by native builds.** Install scripts may legitimately grow files. These are recorded as `FILE_GROWN` (info): never condemned, and listed only with `--verbose`.

## Repository layout

```
.kiro/               specs, steering, hooks, custom agents, MCP settings
cli/                 the npm package autopsy-cli (binary: autopsy)
  src/               types; engine (sri, tarball, lockfile, disk, census, cache, registry, reanimate, patches);
                     crew/ (the four organs), consult/ (seal, advisories), catalogue, verdict, scan, gate, render/, mcp,
                     shell + guard (the agent hook) + shim (runtime shims), cli, index (API)
  test/              unit tests; test/crew/ per organ, test/properties/ the property-based tests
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
npm test                          # AUTOPSY_OFFLINE_TESTS=1 skips the registry tests
npm run build                     # dist/cli.js
DEMO_NONINTERACTIVE=1 bash scripts/demo.sh
```

The runtime has exactly one dependency (`diff`). SRI, tar parsing, npm-cache lookup, registry access, signature checks and the MCP server are implemented in-house.

## How Kiro is used

Built spec-first: the first five specs and the steering were committed before the engine, crew and CLI code (`1977b76` "Spec the autopsy crew before any code" holds them with only the package scaffolding and shared types; the code commits follow; see `git log`). The code was written by an AI coding agent working from these specs. The hooks, custom agents and MCP settings were added later, together with the CLI (`4258e62`). The sixth spec, `post-mortem` (SARIF, seal, advisories), came with those features. Everything below is in the repository; open the folder in Kiro and it reads `.kiro/` from there.

| Artifact | What it is | How to use it |
|---|---|---|
| **7 specs** in [`.kiro/specs/`](.kiro/specs) | `reanimation-engine`, `autopsy-crew`, `cli-and-ci`, `mcp-server`, `landing-site`, `post-mortem`, `agent-guard`. Each is `requirements.md` (user stories with EARS criteria: *WHEN … THE engine SHALL …*) → `design.md` → `tasks.md` (each task cites its requirements). Five designs define 28 numbered correctness properties, e.g. *Property 1: SRI round-trip … Validates: Requirements 2.1, 2.2*. | Read a design before changing its module; continue or re-run work from `tasks.md`. Each property-based test in [`cli/test/properties/`](cli/test/properties) names the property it checks (`// Feature: cli-and-ci, Property 1: JSON mode is pure JSON`), and [`catalogue.test.ts`](cli/test/crew/catalogue.test.ts) fails if the finding table in the autopsy-crew design and [`catalogue.ts`](cli/src/catalogue.ts) disagree. |
| **4 steering files** in [`.kiro/steering/`](.kiro/steering) | `product.md` (vocabulary, verdict rules, honest limits), `tech.md`, `structure.md` (always included) and `crew-organs.md` (included only for files under `cli/src/crew/`, the crew's tests and `cli/src/verdict.ts`). | Nothing to do: Kiro adds them to the agent's context. Edit them when a rule changes. |
| **4 hook files** in [`.kiro/hooks/`](.kiro/hooks) | [`guard-shell-commands`](.kiro/hooks/guard-shell-commands.json): `autopsy guard` (from the local build) before every shell command, blocking project code that would run from a tampered `node_modules`, and after npm installs ([agent guard](#agent-guard)). [`cli-checks-on-save`](.kiro/hooks/cli-checks-on-save.json): typecheck and offline tests when a `.ts` file under `cli/src` or `cli/test` is saved. [`autopsy-on-lockfile-save`](.kiro/hooks/autopsy-on-lockfile-save.json): an agent prompt that runs `autopsy_project` over MCP when a lockfile is saved and lists every MONSTER and UNKNOWN with its evidence. [`spec-drift-on-stop`](.kiro/hooks/spec-drift-on-stop.json): when the agent stops after editing `cli/src`, compares task checkboxes and the finding table with the code. | Each fires on its trigger once Kiro loads `.kiro/hooks/`; set `"enabled": false` to turn one off. The lockfile hook needs the MCP server below, and the guard needs `cli/dist` (build the CLI first; without it the guard fails open with a warning). |
| **5 custom agents** in [`.kiro/agents/`](.kiro/agents) | [`coroner`](.kiro/agents/coroner.json): runs autopsies over MCP and explains verdicts; file writes and shell are denied. One maintainer per organ ([`byte-diff`](.kiro/agents/byte-diff.json), `script-sniffer`, `provenance`, `graph-drift`): each may write only its organ source and its tests, and runs those tests at session start. Prompts are in [`prompts/`](.kiro/agents/prompts). | Start a Kiro session with one of them: ask the coroner whether `node_modules` in a path was tampered with, or ask an organ's maintainer to change what that organ flags. |
| **MCP settings** [`.kiro/settings/mcp.json`](.kiro/settings/mcp.json) | This workspace's `autopsy` server, run from the local build (`node cli/dist/cli.js mcp`), with its three read-only tools auto-approved. | `npm --prefix cli ci && npm --prefix cli run build`, then the tools are available to Kiro's agent in this repo. In your own project use the global `autopsy mcp` from [MCP and Kiro](#mcp-and-kiro). |
| **Kiro power** [`kiro-power/`](kiro-power) | [`plugin.json`](kiro-power/plugin.json) (name and the keywords that activate it), [`mcp.json`](kiro-power/mcp.json) (`autopsy mcp`, after `npm i -g autopsy-cli@0.1.0`) and the [`autopsy` skill](kiro-power/skills/autopsy/SKILL.md) (when to run an autopsy and how to read each verdict). | Powers panel → **Add Custom Power** → import from the repository URL or from the `kiro-power/` folder, then ask whether `node_modules` has been tampered with. |

## License

[MIT](LICENSE)
