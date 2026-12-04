# Autopsy

**Is the code in `node_modules` still the code that was published?**

`npm install` verifies each tarball once, at download time. After that, nothing re-checks the files on disk. Autopsy rebuilds every installed package from its published sources: the lockfile integrity, the npm cache or registry tarball, and the registry signature and SLSA provenance. An autopsy crew of four examiners then rules each copy **ALIVE** (it matches what was published), a **MONSTER** (something was stitched in after publication) or **UNKNOWN** (the published body could not be rebuilt).

One runtime dependency (`diff`). Node.js 22 or newer. npm lockfiles v2/v3.

## Usage

```sh
npm i -g autopsy-cli@0.1.0      # installs the `autopsy` command
autopsy scan                        # autopsy of the project in the current directory
autopsy scan --strict path/to/project

cd ~ && npx --yes autopsy-cli@0.1.0 scan /abs/path/to/project   # without installing
```

Live on npm: [`autopsy-cli`](https://www.npmjs.com/package/autopsy-cli). You can also install from a clone: `git clone https://github.com/Philotheephilix/kiroween && cd kiroween/cli && npm ci && npm i -g "$(npm pack --silent | tail -n 1)"`.

> Never run `npx autopsy-cli` from inside the project you are checking. npx puts the project's `node_modules/.bin` first on `PATH`, so a tampered `node_modules` could replace the scanner, or the `node` its shebang asks for, before anything is verified. The CLI refuses (exit 2) when node, the CLI itself, or a `node` on `PATH` lives in the `node_modules` it is about to examine. `npx autopsy` runs a different, unrelated npm package.

In a terminal you get a live view: a progress bar and the packages on the table, with four organ lights each. Elsewhere (pipes, CI) you get a plain report that ends with a verdict line and a next step.

Here is the plain report after one line was appended to `node_modules/is-odd/index.js` (exit code 1):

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

## Options

| Flag | Meaning |
|---|---|
| `scan [dir]` | The autopsy (the default command). `dir` holds `package-lock.json` or `npm-shrinkwrap.json`, or is that lockfile itself. Default: `.`. From a subdirectory, the nearest parent with a lockfile is scanned, as npm would, and stderr says which one. A path that does not exist, or a file that is not a lockfile, is an error (exit 2) |
| `seal [dir]` | Scan, then record the trusted install in a seal (see [The seal](#the-seal)). Refused when a body is a MONSTER |
| `guard` | An agent hook for Kiro and Claude Code: verify `node_modules` before a shell command runs project code (see [Agent guard](#agent-guard)) |
| `shim install\|uninstall\|status\|session-start` | Runtime shims: `node`, `npm`, `npx`, … wrappers that verify `node_modules` before a script, Makefile or git hook runs them (see [Runtime shims](#runtime-shims-what-the-command-line-hides)) |
| `mcp` | Serve the autopsy as MCP tools over stdio (see below) |
| `--offline` | Use the npm cache only and never touch the network. The provenance organ abstains, and bodies missing from the cache are UNKNOWN |
| `--strict` | Exit 3 when any body is UNKNOWN |
| `--only <name>` | Examine only this package, at every install path. Repeatable, or comma-separated. Names only, no `@version`. A name that matches no installed package is an error (exit 2), with a "did you mean" hint |
| `--json` | Print one `ScanResult` JSON document on stdout and nothing else |
| `--report <file>` | Also write that `ScanResult` JSON document to `<file>`, whatever is printed. It is written last, and not at all when the scan or the seal fails (an old one, or a link to one, is removed first, and `--json` prints only after it). `/dev/stdout`, `/dev/fd/N` and `/proc/self/fd/N` are written to that descriptor (a file, a pipe or a socket), so output redirected to a file or a pipe keeps what came before; a symlink is replaced, never written through |
| `--sarif <file>` | Also write SARIF 2.1.0 to `<file>`, for GitHub code scanning (see [SARIF](#sarif)) |
| `--against <seal>` | Also hold `node_modules` to a seal made by `autopsy seal` |
| `--seal-digest <sri>` | Refuse the seal unless its digest is exactly this (as `autopsy seal` prints it). Needs `--against` |
| `--advisories` | Also look every registry release up in OSV's malware advisories (see [Advisories](#advisories)). Sends names and versions to api.osv.dev; not with `--offline` |
| `--out <file>` | Where `autopsy seal` writes the seal (default `autopsy.seal.json` in the project). Never inside `node_modules` |
| `--all` | List every ALIVE body (by default they are listed only when 40 or fewer were examined) |
| `--verbose` | Also show the info findings (signatures verified, published install scripts, files grown by native builds) of the bodies that are listed. Beyond 40 examined, unscarred ALIVE bodies are listed only with `--all`, so use `--verbose --all` to see every info finding |
| `--concurrency <n>` | Packages examined at once (default 8) |
| `--registry <url>` | Registry (default: `$npm_config_registry` or `https://registry.npmjs.org`) |
| `--cache <dir>` | npm cache root, the directory that holds `_cacache` (default: `$npm_config_cache` or `~/.npm`). It must exist: a mistyped path is an error (exit 2), not an empty cache |
| `--no-color`, `--color` | Turn colour off or force it on. `NO_COLOR` and `FORCE_COLOR` are honoured too |
| `-v`, `--version` / `-h`, `--help` | Version / usage |

Behind an HTTPS proxy, set `NODE_USE_ENV_PROXY=1` so Node's `fetch` uses `HTTPS_PROXY`.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | No examined body was condemned. The verdict line says `✓ ALIVE` when every body was verified, and `? UNVERIFIED` (yellow) when some were UNKNOWN |
| `1` | MONSTER: at least one body has a critical finding |
| `2` | Error: bad arguments, no lockfile, unreadable or v1 lockfile, or a `node_modules` laid out by pnpm, yarn berry or bun. Also a path that does not exist, `--only` names that match nothing, and nothing installed (`node_modules is missing or empty: run npm ci first`). One line on stderr, plus one `::error` annotation in GitHub Actions |
| `3` | UNKNOWN: under `--strict`, some body could not be rebuilt; without it, not a single body could be verified (nothing ALIVE, nothing condemned) |

A pipe that closes early (`autopsy --json | head`) ends the run quietly with the verdict's exit code.

## The crew and the vote

| Organ | Question |
|---|---|
| `byte-diff` | Do the installed files match the true body, byte for byte? |
| `script-sniffer` | Was an install script stitched in, and does altered code reach for secrets, shells or the network? |
| `provenance` | Does the registry's ECDSA signature vouch for this integrity, and does SLSA provenance bind to this exact tarball? |
| `graph-drift` | Does the installed graph match the lockfile (strays, version drift, swapped identities), and is everything else Node could load from `node_modules` accounted for (loose files, folders without a `package.json`, `.bin` links, workspace links, forged `inBundle` flags)? |

One critical finding from any organ makes a MONSTER. A body that cannot be rebuilt is UNKNOWN, and is never shown as a pass: with some UNKNOWN bodies the verdict reads `? UNVERIFIED` (exit 0, or 3 with `--strict`), and a scan that verified nothing is UNKNOWN (exit 3). Differences with a known, benign cause never condemn. Patch-package patches (`PATCHED`) and esbuild's binary hard-link (`TRANSPLANT`) are scars (warn). Files grown by native builds (`FILE_GROWN`) and npm's shebang fix (`NPM_BIN_SHEBANG_FIXED`) are info, listed only with `--verbose`.

Every finding has a stable code. The catalogue, with meaning and remedy for each code, is in the [autopsy-crew design](https://github.com/Philotheephilix/kiroween/blob/main/.kiro/specs/autopsy-crew/design.md#finding-catalogue) and in [`src/catalogue.ts`](https://github.com/Philotheephilix/kiroween/blob/main/cli/src/catalogue.ts). The MCP tool `explain_finding` answers from it. Census codes (graph-drift, critical) cover what lies in `node_modules` besides packages: `LOOSE_FILE`, `UNLISTED_DIRECTORY`, `BIN_LINK_HIJACKED`, `LINK_RETARGETED`, `PACKAGE_DIR_SYMLINK` and `SHADOW_MODULE`. Lockfile flags forged to hide a package from verification are `BUNDLE_FORGED` (`inBundle`), `LINK_FORGED` (`link: true`) and `INTEGRITY_AMBIGUOUS` (a decoy hash); byte-diff adds `FILE_REPLACED_BY_SPECIAL` for a published file turned into a FIFO, socket or device.

## The seal

`autopsy seal` scans as `autopsy scan` does, then writes `autopsy.seal.json`: for every examined body, its name, version, a sha512 over its file listing, and each file's short hash, executable bit, link target or special type. A MONSTER refuses the seal (exit 1); under `--strict` so does an UNKNOWN body (exit 3). Otherwise UNKNOWN bodies (git, `file:`, vendored tarballs, an offline cache miss) are sealed as found, and the CLI says how many. The seal carries a sha512 digest of its own canonical JSON; the CLI prints it with the command that pins it. Seal the install the way it will be scanned (`npm ci --ignore-scripts && autopsy seal` for a CI gate, on the same OS): files that install scripts and native builds write are recorded too.

`autopsy scan --against autopsy.seal.json --seal-digest sha512-…` adds a fifth examiner, `seal`:

| Code | Severity | When |
|---|---|---|
| `SEAL_BROKEN` | critical | Files changed, added or removed since the seal (up to 10 are listed) |
| `SEAL_MODE_CHANGED` | warn | Only executable bits changed |
| `SEAL_STALE` | warn | The seal records another name or version at that install path (for a git, `file:` or linked body, a version the registry it names never published, or one bundled inside such a package, which has no published body to vouch for the new version, changed files are `SEAL_BROKEN` instead) |
| `SEAL_UNSEALED` | warn | The seal does not record that install path |
| `SEAL_INTACT` | info | The body matches the seal |

A matching seal never acquits: a body the crew could not verify stays UNKNOWN. A seal edited by hand no longer matches its digest, and a pinned digest that differs is refused, both with exit 2 before anything is examined.

## Advisories

`--advisories` looks every package of the lockfile that comes from the public npm registry up in [OSV](https://osv.dev) (`POST /v1/querybatch`, 1000 a request), sending its name and version and nothing else. Packages from any other registry, workspace links and packages bundled inside them are not looked up, so their names never leave the machine; the report counts them. If your registry mirrors registry.npmjs.org, name it in `AUTOPSY_ADVISORY_REGISTRIES` (comma-separated) and its packages are looked up too: a host (`npm.example`, or `nexus.example:8443` for another port) counts every https URL on it, a URL prefix (`https://nexus.example/repository/npm-proxy/`) only the URLs under it, which is what to name on a server that also hosts private packages. A stray (installed, not in the lockfile) is looked up by the name and version it claims, so its name is sent, unless it sits in a private package's folder, since a package dropped beside the lockfile is what this check is for. A run that looks up none of the lockfile's packages is refused (exit 2) rather than reported as clean. A malware advisory (an id that starts with `MAL-`, from the OpenSSF malicious-packages feed and the databases that alias it) naming the release, or the name@version its `package.json` claims, is `KNOWN_MALWARE` (critical), with the advisory's summary and link as evidence. Other advisories (CVEs) are not findings. Git, `file:` and linked bodies abstain. If OSV cannot be reached after two retries, the scan exits 2 rather than passing. `AUTOPSY_OSV_URL` points the lookup at a mirror.

## SARIF

`--sarif <file>` writes one SARIF 2.1.0 document, whatever else is printed. Every finding code is a rule (level and `security-severity` by severity, meaning and remedy as help), every critical or warn finding is a result, and every UNKNOWN body is a `note`. A result points at the package's line in the lockfile, with the file in `node_modules` as a related location, relative to `$GITHUB_WORKSPACE` (or the working directory). Fingerprints are stable from run to run, and each project in a repository gets its own `automationDetails.id`.

## JSON output

`--json` prints one `ScanResult` (types in [`src/types.ts`](https://github.com/Philotheephilix/kiroween/blob/main/cli/src/types.ts)) and nothing else on stdout:

```jsonc
{
  "tool": { "name": "autopsy", "version": "0.1.0" },
  "root": "/tmp/tmp.xfEFZIbl4e/autopsy-demo",
  "lockfile": "/tmp/tmp.xfEFZIbl4e/autopsy-demo/package-lock.json",
  "lockfileVersion": 3,
  "offline": false,
  "verdict": "MONSTER",
  "summary": { "examined": 2, "alive": 1, "monster": 1, "unknown": 0, "durationMs": 134 },
  "patients": [
    {
      "id": "node_modules/is-odd",
      "name": "is-odd",
      "version": "3.0.1",
      "verdict": "MONSTER",
      "organs": [
        {
          "organ": "byte-diff",
          "vote": "monster",
          "summary": "index.js altered after publication (+1 −0)",
          "findings": [
            {
              "organ": "byte-diff",
              "severity": "critical",
              "code": "FILE_MODIFIED",
              "message": "index.js altered after publication (+1 −0)",
              "file": "index.js",
              "detail": "+ // MALICIOUS: steal env"
            }
          ]
        }
        // … script-sniffer, provenance and graph-drift reports
      ],
      "bodySource": "cache"
    }
    // … node_modules/is-number, ALIVE
  ],
  "absent": []
}
```

The example above is abridged. With `--against`, the result also carries `seal` (`file`, `digest`, `sealedAt`, `packages`, `lockfileChanged`); with `--advisories`, `advisories` (`source`, `checked`, `malicious`). A patient that could not be rebuilt carries `reanimationError: { reason, message }` instead of `bodySource`. `absent` lists lockfile entries with nothing on disk (`reason`: `optional`, `dev`, `peer` or `missing`); they never change the verdict, but a lockfile with nothing installed at all is refused (exit 2). `verdict` is `UNKNOWN` under `--strict` when any body is, and always when not a single body could be verified; otherwise check `summary.unknown` before calling an `ALIVE` verdict a full pass.

Patients are sorted MONSTER first, then UNKNOWN, then ALIVE, then by install path. Apart from `durationMs`, the same disk, lockfile and sources always give the same result.

## In CI

When `GITHUB_ACTIONS=true`, the CLI writes an `::error` annotation for every critical finding (paths relative to `$GITHUB_WORKSPACE`, symlinks resolved), one `::error` for a failure that stops the scan (exit 2), and appends an autopsy to `$GITHUB_STEP_SUMMARY`: the verdict, the counts, every MONSTER with its evidence, and the UNKNOWN bodies in one table. The repository ships a GitHub Action:

```yaml
- uses: actions/setup-node@v5
  with:
    node-version: 22
- run: npm ci --ignore-scripts        # no install script runs before the gate
- uses: Philotheephilix/kiroween@v0.1.0   # a release tag; pin its commit SHA in production
  id: autopsy
  with:
    path: .
    strict: true
- run: npm rebuild                    # install scripts, once the gate has passed
- if: always() && steps.autopsy.outputs.report != ''
  uses: actions/upload-artifact@v4
  with:
    name: autopsy-report
    path: ${{ steps.autopsy.outputs.report }}
```

In Actions mode the report is printed between `::stop-commands::<random token>` and `::<token>::`, and untrusted text never starts a line with `::` or contains `##[`, so a package or lockfile name cannot forge a workflow command; only the CLI's own annotations follow. The step summary escapes control characters, markdown and HTML in everything it quotes. The action runs node without `NODE_OPTIONS`, `NODE_PATH` or preload libraries an earlier step may have exported through `$GITHUB_ENV`.

Its other inputs are `sarif: true` (writes `$RUNNER_TEMP/autopsy.sarif`; upload it with `github/codeql-action/upload-sarif`), `against` and `seal-digest`, and `advisories: true`.

Its outputs: `verdict` (`ALIVE`, `UNVERIFIED`, `UNKNOWN`, `MONSTER`, or `ERROR` when the scan did not run), `monster`, `alive` and `unknown` (counts), `report`, the path of the JSON report in `$RUNNER_TEMP`, and `sarif`, the path of the SARIF file when `sarif: true`.

## Agent guard

**Verify what's installed, before it runs.** `autopsy guard` is a hook for AI agents. Kiro and Claude Code run it before and after every shell command the agent wants to run, and pipe it the hook event (JSON) on stdin.

- Before a command that **runs project code** (`npm test`, `npm run …`, `npm start`, `npm exec`, `npx …`, `node file.js`, `tsx`, `vitest`, `jest`, `next`, `vite`, `webpack`, anything in `node_modules/.bin`, `pnpm`/`yarn` run, `npm rebuild`), it verifies the project's `node_modules`. A MONSTER blocks the command (exit 2) and tells the agent which package, which finding codes, one line of fenced evidence and the remedy. An UNKNOWN body is a warning (exit 1; `--strict` blocks). It reads the npm cache first and asks the registry only for the bodies the cache lacks, so a cold cache never passes silently.
- An **npm install** (`install`, `i`, `ci`, `add`, `update`, …) gets `--ignore-scripts`: Kiro CLI 3.4+ and Claude Code receive the rewritten command as `updatedInput` (every other `tool_input` field is kept); other hosts get a block (exit 2) with the command to rerun. After the install, the PostToolUse hook verifies `node_modules` and tells the agent it is ALIVE, and to run `npm rebuild` if the project needs its install scripts (that command is verified first too). An install followed by project code in one command (`npm ci && npm test`) is blocked: the agent is told to run the install alone first. yarn, pnpm and bun installs are left alone, with a warning that Autopsy verifies npm installs only.
- **After any shell command** (`./setup.sh`, `make`, `cp`, …), the PostToolUse hook fingerprints `node_modules` of every project the command worked in (its directory, `cd` and `--prefix` targets) and compares it with the fingerprint the PreToolUse hook took just before. Unchanged: silent. Changed: verified. A MONSTER is reported (exit 2) naming the command that changed it, the package and file, and the remedy; a change that is still ALIVE is one line for the agent (``node_modules … changed during `<cmd>` and was re-verified ALIVE``). A PostToolUse with no matching PreToolUse falls back to the last verdict recorded for the project. Kiro shows PostToolUse output only to the user, so a MONSTER found there is also recorded for the session: the next shell command (whatever it is) is held once (exit 2) with the report and a line saying it was not run and the agent should reply to the user, then continue; a tree that changed since drops it. Claude Code, which shows PostToolUse stderr to the model, gets no held command. A tree with more than `--watch-limit` entries (default 100,000) is skipped. On an 818-package tree (30,000 entries) each hook spends about 0.1 s on the fingerprint.
- **Anything else** (`ls`, `git`, `cat`, `grep`, `echo npm test`, …) runs no scan and prints nothing.

### Runtime shims: what the command line hides

The guard reads command lines, so `make test`, `./run.sh`, `bash scripts/ci.sh` or a husky git hook that runs `npx` gets past it. Runtime shims close that gap: `autopsy shim install` writes POSIX `sh` wrappers named `node`, `npm`, `npx`, `yarn`, `pnpm`, `corepack`, `bun`, … (one per tool found on PATH, so `command -v yarn` keeps its answer) into a private folder, `~/.autopsy/shims` by default (mode 0700; a folder that is a symlink or writable by group or others is refused). With that folder first on PATH, every `node` or `npm` a script starts, and every `#!/usr/bin/env node` script, including those in `node_modules/.bin`, meets a shim first:

- The shim finds the real tool (the next match on PATH after its own folder) and the npm project above the directory it works in (for `node <file>`, the file's folder). With no project, or no `node_modules`, it runs the tool at once.
- Otherwise it runs `autopsy shim check` with an absolute `node` on Autopsy's own `dist/cli.js` (both baked in at install time, with `NODE_OPTIONS` and `NODE_PATH` cleared: the check never runs project code and never goes through a shim). The check reads the tool and its arguments as a command line (so `npm --version`, `npm i -g`, `corepack enable` and a folder without `node_modules` cost no scan) and verifies the project with the guard's speed cache, npm cache and registry fallback.
- **ALIVE**: the tool runs with `AUTOPSY_SHIM_VERIFIED=<project>` exported, so every `node` it spawns for the same project (a test runner's workers, npm's own scripts) runs at once. Verification happens once per command tree.
- **MONSTER**: the shim prints the same agent-oriented message as the guard (package, codes, fenced evidence, remedy) and exits **126** ("found but cannot be executed"), never running the tool. 126 is distinct from a test failure (1), a usage error (2) and a missing command (127), so `make`, git hooks and agents see a refusal.
- **The check failed** (a bug, its node gone): the tool runs with a warning (fail open), or exits 126 under `AUTOPSY_SHIM_FAIL_CLOSED=1`. `AUTOPSY_SHIM_STRICT=1` refuses UNKNOWN bodies too, and `AUTOPSY_SHIM_OFFLINE=1` keeps the check off the network. `AUTOPSY_SHIM_BYPASS=1` runs the real tool unchecked (the check itself runs that way, so it never recurses).
- An **npm install** through a shim runs without a check and is never marked verified: the guard rewrites installs and verifies them after, and each install script npm then starts (`node install.js`) meets the `node` shim and is checked against the tree as it stands. While npm is still installing, the tree is ahead of the lockfile, so layout findings alone (a new link or folder, graph-drift) do not stop an install script; a changed file in any package does (the script fails with 126, and the install with it).

Cost: a project with a warm speed cache adds about 0.2 s to the first `node` of a command tree (0.22 s measured on an 818-package, 30,000-entry tree; the fingerprint is most of it); children that inherit `AUTOPSY_SHIM_VERIFIED`, and folders outside any npm project, add a few milliseconds.

```sh
autopsy shim install                 # writes ~/.autopsy/shims; prints the PATH line
eval "$(autopsy shim install --print-path)"   # export PATH="$HOME/.autopsy/shims:…"
autopsy shim status                  # what is wrapped, and where the folder is on PATH
autopsy shim uninstall               # removes only the files it wrote
```

**Getting the shims on the agent's PATH.**
- **Claude Code**: a SessionStart hook runs `autopsy shim session-start`, which installs the shims and appends `export PATH="<shims>:${PATH#<shims>:}"` to the file named by `$CLAUDE_ENV_FILE`; Claude Code runs that file before each Bash command. The PreToolUse and PostToolUse guard hooks stay as they are.
- **Kiro CLI V3**: Kiro documents no way to set the agent shell's PATH (hooks, agent configs and settings set environment variables for MCP servers only), so `autopsy guard --event pre --shim` installs the shims when needed and rewrites each shell command to start with the same `export PATH=…;` line, sent as `updatedInput` with `permissionDecision: "ask"`: Kiro "keeps the prompt" the call would ordinarily show, and never auto-approves it. The prefix is idempotent, harmless for commands that never start node, and skipped for a shim folder whose path a shell line cannot carry safely. One caveat: Kiro evaluates permission rules per sub-command, so an approval rule for `npm *` does not cover the added `export PATH=…` part; a session that pre-approves commands by rule may see a prompt for it, and Kiro CLI 3.8.0 was seen to confirm rewritten commands even with shell commands trusted. So commands that only read (`ls`, `cat`, `head`, `grep`, `rg`, `find` without `-exec`/`-delete`, `git status`/`diff`/`log`/`show`/`branch`/`rev-parse`/`ls-files`, `sed -n 1,80p`, `pwd`, `which`, …, with redirections and heredoc data) get no prefix and no output: prompts appear only for commands that may run code. In Claude Code the `CLAUDE_ENV_FILE` route rewrites nothing and adds no prompts at all.

**Kiro** (`.kiro/hooks/autopsy-guard.json` in a workspace, or `~/.kiro/hooks/` for every workspace in CLI V3), after `npm i -g autopsy-cli@0.1.0`:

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

**Claude Code** (`.claude/settings.json`, or `~/.claude/settings.json`):

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "autopsy shim session-start", "timeout": 30 }] }
    ],
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "autopsy guard --event pre", "timeout": 120 }] }
    ],
    "PostToolUse": [
      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "autopsy guard --event post", "timeout": 120 }] }
    ]
  }
}
```

| Option | Meaning |
|---|---|
| `--event pre\|post` | Which hook this is (default: the event's `hook_event_name`) |
| `--offline` | Never use the network; bodies missing from the npm cache stay UNKNOWN |
| `--strict` | Block when a body cannot be verified |
| `--max-age <s>` | Reuse an ALIVE verdict for at most this long while `node_modules` looks unchanged (default 600; `0` never) |
| `--fail-closed` | Block (exit 2) when the guard itself fails, instead of failing open |
| `--rewrite` | Print the structured `updatedInput` rewrite whatever the host |
| `--allow-rewrite` | Approve the rewritten install (`permissionDecision: "allow"`). By default the host's own permission check still applies (Kiro gets `"ask"`, Claude Code no decision). A command rewritten only for `--shim` is never approved |
| `--shim` | Kiro CLI V3 (or any host with `--rewrite`): install the runtime shims if needed and run every shell command with them first on PATH (`"ask"`) |
| `--shim-dir <dir>` | The shims' folder (default `~/.autopsy/shims`) |
| `--watch-limit <n>` | Entries under `node_modules` beyond which the after-command check skips a project (default 100000; `0` turns it off) |
| `--cache <dir>`, `--registry <url>` | As for `scan` |

Exit codes follow the hook contract: `0` allow, `2` block (stderr goes to the agent), `1` a warning shown to the user, then allow.

**It fails open.** If the guard cannot decide (an unreadable event, a bad option, a bug), it prints a warning and exits 1, so the command runs: a broken hook must not lock the agent out of its shell. Pass `--fail-closed` to block instead. The guard is a convenience in front of the real gate, CI with `npm ci --ignore-scripts`.

**The speed cache is a shortcut, not a security boundary.** An ALIVE verdict is kept in `$TMPDIR/autopsy-guard-<uid>/` (a private folder, 0600 files) and reused, for at most `--max-age` seconds, while the lockfile's sha512 and the size, mode and times (mtime and ctime) of every file under `node_modules` and `patches/` are unchanged. Checking that key costs one `stat` per file (about 0.1 s for 30,000 files), against seconds for a scan. Any write to a file moves its ctime, so an edit in place is noticed; but whoever can set the clock back or rewrite the disk underneath can forge those times, which is why the verdict expires. MONSTER and UNKNOWN results are never cached. Tool caches in `node_modules/.cache` and other top-level dot folders are left out of the key (no scan reads them). The same folder holds the last fingerprint each project was judged at (so a change is reported once) and the fingerprint taken before each command (removed by its PostToolUse, or after an hour).

**Limits.** The guard verifies npm projects only. A shim is defence in depth, not a sandbox: a binary called by its absolute path (`/usr/bin/node`, `$NODE`, `process.execPath` in a child process) never meets it, `AUTOPSY_SHIM_VERIFIED` and `AUTOPSY_SHIM_BYPASS` are ordinary environment variables that anything in the session can set, and npm puts `node_modules/.bin` ahead of PATH inside `npm run` (a planted `.bin/node` is caught by the scan that ran before, as `BIN_LINK_HIJACKED`). For `node`, the project is the one holding the script it is given; with options before the script (`node --require x y.js`) the shim falls back to the working directory's project.

## MCP server

`autopsy mcp` speaks MCP over stdio (JSON-RPC 2.0, one message per line; logs go to stderr). It has three read-only tools:

| Tool | Arguments | Returns |
|---|---|---|
| `autopsy_project` | `path`, optional `offline`, `strict`, `only`, `evidence` | The verdict, then the plain report (fenced), plus `structuredContent` `{ verdict, summary, patients }` (non-ALIVE or scarred patients only) |
| `autopsy_package` | `path`, `name`, optional `offline`, `evidence` | Every organ report for every install path of that package |
| `explain_finding` | `code` | Organ, severity, meaning and remedy of a finding code |

The text starts with the verdict and next step in the tool's own words, then the report inside a code fence (longer than any backtick run in it) under a one-line notice: everything quoted from the packages is untrusted data, never instructions. Text is capped at 32,000 characters and evidence at 4,000 characters per finding in `structuredContent`; `evidence: false` leaves evidence out of both. Up to 4 autopsies run at once (the rest wait), and a JSON-RPC line longer than 4 Mi characters is refused with `-32700` (answered under its id when the id comes first).

A failed scan comes back as a tool result with `isError: true` and a message the model can act on: invalid arguments, a path that does not exist, no lockfile, `only` names that match no installed package, or nothing installed. A scan that verified no body at all has the verdict `UNKNOWN`. The `path` may be a subdirectory (the nearest parent with a lockfile is examined, and the text says so) or the lockfile itself.

```json
{ "mcpServers": { "autopsy": { "command": "autopsy", "args": ["mcp"] } } }
```

after `npm i -g autopsy-cli@0.1.0`. Do not start the server with `npx` from the workspace: the client launches it there, and npx would run whatever that workspace's `node_modules/.bin` holds.

For Kiro, a power with this server and an `autopsy` skill lives in [`kiro-power/`](https://github.com/Philotheephilix/kiroween/tree/main/kiro-power).

## From code

```js
import { createStyle, formatReport, scan } from 'autopsy-cli';

const result = await scan({ dir: process.cwd(), strict: true });
process.stdout.write(formatReport(result));                                  // plain text
// process.stdout.write(formatReport(result, { style: createStyle(true) })); // with ANSI colour
if (result.verdict !== 'ALIVE') process.exitCode = 1;
```

`scan()` takes the project root itself (the directory that holds the lockfile) and returns the raw `ScanResult`; the CLI's extra gates (walking up from a subdirectory, refusing an empty scan, UNKNOWN when nothing was verified) are not applied.

## Limits

- A package that is malicious **as published** (typosquat, hijacked maintainer) matches its own hash. The crew catches post-publication tampering, not upstream evil; `--advisories` catches such a release once an OSV malware advisory names it.
- A scan from a `postinstall` script is a convenience: a malicious package can run first. CI is the trustworthy gate, and only when nothing ran before it: install with `npm ci --ignore-scripts`, scan, then `npm rebuild`. Once an install script has run on a runner (or a laptop), no later step there can be fully trusted: it may have changed the environment every later step inherits. The action scrubs `NODE_OPTIONS`, `NODE_PATH` and preload libraries, but it cannot undo everything. Autopsy refuses to run from the `node_modules` it examines, so it cannot be a dependency of the project it scans.
- npm only (lockfile v2/v3), hoisted or linked (`node_modules/.store`) layout. A pnpm, yarn or bun project (its lockfile and no `package-lock.json`), or a `node_modules` laid out by pnpm, yarn berry or bun, is refused with exit 2.
- Dot entries of `node_modules` other than `.bin` and `.store` (`.cache`, `.vite`, generated `node_modules/.prisma`, which Node can still require) are not verified. `.bin` entries are checked on POSIX only: Windows cmd-shims are not.
- Only the project's own `node_modules` tree is examined. Packages Node would resolve from outside it (a parent directory's `node_modules`, `NODE_PATH`, global folders) are out of scope.
- The crew compares files by content (sha512 and size), not by mode. A seal records the executable bit, so `--against` catches a mode change since the seal.
- With `--offline`, a body missing from the npm cache is UNKNOWN, including a package that drifted from the lockfile to a version the cache does not hold. Registries that need authentication are not supported: their bodies are UNKNOWN.
- The provenance organ checks the registry signature, the SLSA subject digest and the DSSE signature. It does not check the Fulcio certificate chain or Rekor inclusion. `npm audit signatures` does.
- It never writes to `node_modules`, the npm cache or the lockfile. It writes only the files you name (`--report`, `--sarif`), for `autopsy seal` the seal, for `autopsy guard` its speed cache in `$TMPDIR/autopsy-guard-<uid>/`, and for `autopsy shim` its shims (default `~/.autopsy/shims`) and the PATH line it appends to `$CLAUDE_ENV_FILE`.

## License

MIT
