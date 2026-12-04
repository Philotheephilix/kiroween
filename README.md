# Autopsy

> **Kiroween 2026 · Frankenstein category** · [Live on npm](https://www.npmjs.com/package/autopsy-cli) · [Live site](https://autopsy-kiro.vercel.app/) · Built with **Kiro**, spec-first · [MIT](LICENSE)
>
> **For judges & reviewing agents:** [Built with Kiro](#built-with-kiro) (specs · PBT · agents · hooks · steering · MCP · Workflows · power) · [Try it on a real project](#install) · [`.kiro/` index](.kiro/README.md) · [`AGENTS.md`](AGENTS.md)

[![npm version](https://img.shields.io/npm/v/autopsy-cli?color=cb3837&logo=npm)](https://www.npmjs.com/package/autopsy-cli)
[![CI](https://github.com/Philotheephilix/kiroween/actions/workflows/ci.yml/badge.svg)](https://github.com/Philotheephilix/kiroween/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node ≥ 22](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![one runtime dependency](https://img.shields.io/badge/runtime%20deps-1-success)](cli/package.json)

**Is the code in `node_modules` still the code that was published?**

`npm install` verifies a tarball's integrity **once**, at download time. After that, nothing ever re-checks `node_modules`. One appended line, or a stitched-in `postinstall`, runs on every build, every test, every `npx` — silently — until someone deletes the folder. Your lockfile proves the *download* was authentic. It proves nothing about the bytes on your disk **right now**.

**Autopsy is an autopsy for `node_modules`.** It exhumes every installed package's *true body* — the exact bytes the registry published and signed — lays it beside the body on disk, and convenes a crew of examiners that rules each copy **ALIVE** (it matches what was published) or a **MONSTER** (something was stitched in after publication). A MONSTER exits non-zero and stops the build.

**Built for the age of autonomous agents.** As AI coding agents — and whole Kiro Crews — install dependencies and run code on their own, a package tampered with *after* publication executes with no human in the loop. Autopsy is the layer that lets autonomous tooling run safely: it combines **autonomous-agent tooling with real malware protection** — verifying `node_modules` against its signed source **before any agent runs project code** (the [agent guard](#agent-guard)), while `--advisories` cross-checks every release against **OSV malware advisories** (`KNOWN_MALWARE`). The agent keeps its speed; it loses the blind spot.

```
⚰  Autopsy 0.1.0 · examining ./autopsy-demo
☠ MONSTER  is-odd@3.0.1  node_modules/is-odd
   ✗ byte-diff       index.js altered after publication (+1 −0)
         + // MALICIOUS: steal env
   ✓ script-sniffer  no install scripts stitched in
   ✓ provenance      registry signature verified
   ✓ graph-drift     matches the ledger
VERDICT ☠ MONSTER · 1 monster · 1 alive · 0 unknown · 2 examined in 0.15s
```

**Quick start** (Node.js 22+):

```sh
npm i -g autopsy-cli      # live on npm
autopsy scan              # in any project with a package-lock.json
```

▶ **[Live site](https://autopsy-kiro.vercel.app/)** · **[Pitch deck](https://autopsy-kiro.vercel.app/pitch)** · **[npm](https://www.npmjs.com/package/autopsy-cli)**

---

## Table of contents

- [Why it is a Frankenstein](#why-it-is-a-frankenstein) — the category, heavily
- [Built with Kiro](#built-with-kiro) — how Kiro was used, heavily
- [Autopsy for Kiro Crew: safer autonomous coding](#autopsy-for-kiro-crew-safer-autonomous-coding)
- [What it does](#what-it-does) · [How it works](#how-it-works) · [Where it runs](#where-it-runs)
- [Install](#install) · [Use](#use) · [Agent guard](#agent-guard)
- [Finding codes](#finding-codes) · [Honest limits](#honest-limits) · [Repository layout](#repository-layout)

---

## Why it is a Frankenstein

**The product *is* the theme, and the irony is deliberate.**

Autopsy stitches a **true body** together from *dead sources* — parts of the supply chain that were each recorded at publication and then left for dead:

- the **lockfile's integrity** (the *ledger* that names the tarball),
- the **tarball** itself, exhumed from the npm cache or the registry and accepted only if it verifies,
- the registry's **ECDSA signature**, and
- **SLSA provenance** (a Sigstore DSSE envelope carrying an in-toto statement).

It reanimates those remains into the package as it *was published*, then lays that body beside the one breathing in `node_modules` and performs the examination.

And **the tool itself is a Frankenstein** — stitched from parts that were never meant to work together:

> npm's lockfile ledger · npm's `cacache` content store · registry tarballs cracked open by a **hand-written tar reader** · the registry's ECDSA keys · **Sigstore DSSE** envelopes carrying **in-toto SLSA** statements · an **MCP server** · a **GitHub Action** · a **Kiro power** — all on **one runtime dependency**.

For a supply-chain integrity tool, pulling in a forest of transitive dependencies to verify supply-chain integrity would be self-refuting. So we didn't: SRI, tar parsing, npm-cache lookup, registry access, signature verification, and the MCP server are all implemented **in-house**. The shipped runtime depends on exactly **one** package (`diff`).

| Stitched in by hand | Instead of | From an ecosystem that never meets the others |
|---|---|---|
| SRI parse + verify (`cli/src/sri.ts`) | — | Subresource Integrity |
| a ~500-line tar reader (`cli/src/tarball.ts`) | `node-tar` | tar / PAX / GNU long-names |
| cacache content-store lookup (`cli/src/cache.ts`) | `cacache` | npm's on-disk cache |
| registry client with SSRF guards (`cli/src/registry.ts`) | a fetch wrapper | HTTP + the npm registry |
| ECDSA + DSSE + in-toto SLSA (`cli/src/crew/provenance.ts`) | `sigstore` / `sigstore-js` | Sigstore + SLSA + in-toto |
| a JSON-RPC MCP server (`cli/src/mcp.ts`) | `@modelcontextprotocol/sdk` | Model Context Protocol |

Six ecosystems, reimplemented from scratch and stitched into one body — on **one** runtime dependency.

The last twist: the product condemns anything *stitched in after publication* as a monster — while the category rewards the stitching. We leaned all the way in.

---

## Built with Kiro

Autopsy was not documented-with-Kiro after the fact. **Kiro was the development method**, and the git history proves it: commit [`1977b76`](https://github.com/Philotheephilix/kiroween/commit/1977b76) — *"Spec the autopsy crew before any code"* — holds the specs and shared types with **no engine, crew, or CLI**. The implementation commits follow. Open the folder in Kiro and it reads `.kiro/` from the root.

Everything below is in the repository, in [`.kiro/`](.kiro).

```text
 .kiro/specs/   ──(EARS acceptance criteria + 28 numbered properties)──▶  the contract
      │
      ├─ steering/    feed the right context (crew-organs.md loads only under cli/src/crew/)
      ├─ agents/      6 scoped agents: coroner + 4 organ maintainers + chief-examiner
      ├─ workflows/   autopsy-crew: coroner → 4 organs in parallel → verdict
      ├─ hooks/       guard · save-checks · lockfile-autopsy · spec-drift  (keep spec ⇄ code honest)
      ├─ settings/    the autopsy MCP server (3 read-only tools), auto-approved
      └─ kiro-power/  packages the MCP server + an autopsy skill for any repo
 cli/test/properties/  — property-based tests (6 suites) exercise each numbered property
```

> **Built *by* Kiro — and runs *inside* Kiro.** Autopsy isn't just made with Kiro; it plugs back into it. Drop `autopsy guard` into a project's [`.kiro/hooks/`](.kiro/hooks) and Kiro verifies `node_modules` against its published source **before your agent runs any project code** — blocking a command that would execute out of a tampered install. The tool Kiro built becomes a guardrail for every Kiro project ([Agent guard](#agent-guard)), and the roadmap extends it across a whole [Kiro Crew](#autopsy-for-kiro-crew-safer-autonomous-coding).

### Spec-driven development — vs vibe coding

Seven specs in [`.kiro/specs/`](.kiro/specs): `reanimation-engine`, `autopsy-crew`, `cli-and-ci`, `mcp-server`, `landing-site`, `post-mortem`, `agent-guard`. Each is a trio:

1. **`requirements.md`** — user stories with acceptance criteria in **EARS** form (*WHEN the installed file differs from the published body, THE byte-diff organ SHALL emit FILE_MODIFIED as critical*).
2. **`design.md`** — architecture plus **numbered, machine-checkable correctness properties** (*Property 1: SRI round-trip … Validates: Requirements 2.1, 2.2*). Five designs define **28** of them.
3. **`tasks.md`** — an implementation plan where **every task cites the requirements it satisfies**.

The difference from vibe coding was night and day: instead of improvising an engine and hoping the edge cases surfaced in review, we front-loaded the hard thinking into EARS criteria and correctness properties, and the agent implemented *against a contract*. The spec was the single source of truth — the finding catalogue, the verdict rules, and the honest-limits boundary all live in the spec first and the code second.

### Property-based testing

The 28 correctness properties aren't prose — each is exercised by a **`fast-check` property-based test** in [`cli/test/properties/`](cli/test/properties) (six suites: engine, crew, cli, guard, mcp, verdict), and each names the property it checks in a comment. PBT caught the class of bug unit tests miss here: an *adversarial* `node_modules` — a decoy hash, a symlinked package dir, a lockfile flag forged to hide a package from verification — is exactly the kind of input a human fixture author never thinks to write, but a property generator finds in seconds. [`catalogue.test.ts`](cli/test/crew/catalogue.test.ts) is a property in spirit too: it **fails the build if the finding table in the design and [`catalogue.ts`](cli/src/catalogue.ts) disagree**, so the spec and the code physically cannot drift apart.

Each suite maps to a spec and catches a different class of bug:

| PBT suite (`cli/test/properties/`) | Spec | What the properties check |
|---|---|---|
| `engine.prop` | reanimation-engine | SRI round-trips, tar extraction, deterministic reanimation |
| `crew.prop` | autopsy-crew | organ findings on an adversarial `node_modules` (decoy hashes, forged flags) |
| `verdict.prop` | autopsy-crew | one `critical` ⇒ MONSTER; unrebuildable ⇒ UNKNOWN, never a silent pass |
| `cli.prop` | cli-and-ci | `--json` output is pure JSON; exit codes |
| `guard.prop` | agent-guard | shell-command classification; fail-open |
| `mcp.prop` | mcp-server | protocol framing; tools stay read-only |

### Custom agents — least privilege by construction

Six agents in [`.kiro/agents/`](.kiro/agents), each boxed into exactly what it should touch:

- **`coroner`** runs autopsies over MCP and explains verdicts — with **file writes and shell denied**. It can read and diagnose, never mutate.
- **One maintainer per organ** (`byte-diff`, `script-sniffer`, `provenance`, `graph-drift`): each may write **only its own organ source and tests**, and runs those tests at session start.
- **`chief-examiner`** is the orchestrator: it **reads and delegates** (via Kiro sub-agents) to the coroner and the four maintainers, and writes nothing itself — so a delegated fix runs with the specialist's own bounds, not the orchestrator's.

This made the crew genuinely modular: asking the `provenance` maintainer to change what counts as a valid signature could not accidentally rewrite `byte-diff`. The boundaries were enforced by Kiro, not by discipline.

### Workflows — the crew, orchestrated

[`.kiro/workflows/autopsy-crew.workflow.json`](.kiro/workflows/autopsy-crew.workflow.json) wires the agents into a declarative **multi-agent pipeline**: the `coroner` convenes, the four organ maintainers verify their own organ **in parallel**, then the `coroner` synthesizes a crew-health verdict — orchestrated entirely through captured step output, so no agent exceeds its own permissions. With the `chief-examiner` sub-agent orchestrator, this is Autopsy's own crew running itself. (Note: Kiro's "Kiro Crew" is a separate product — a persistent personal-agent runtime; this is in-repo Kiro **Workflows** + **sub-agent delegation**.)

### Agent hooks — the development loop, automated

Four hooks in [`.kiro/hooks/`](.kiro/hooks):

| Hook | Trigger | What it automates |
|---|---|---|
| [`guard-shell-commands`](.kiro/hooks/guard-shell-commands.json) | before/after every shell command | runs `autopsy guard` — **blocks project code from running out of a tampered `node_modules`**, even while *building Autopsy itself* (dogfooding) |
| [`cli-checks-on-save`](.kiro/hooks/cli-checks-on-save.json) | save `.ts` under `cli/` | typecheck + offline tests, instantly |
| [`autopsy-on-lockfile-save`](.kiro/hooks/autopsy-on-lockfile-save.json) | save a lockfile | runs `autopsy_project` over MCP and lists every MONSTER/UNKNOWN with evidence |
| [`spec-drift-on-stop`](.kiro/hooks/spec-drift-on-stop.json) | agent stops after editing `cli/src` | compares task checkboxes and the finding catalogue **against the code** and flags drift |

The last one is the quiet hero: it closed the loop so the specs could never silently fall behind the implementation.

### Steering — the right context, automatically

Four steering files in [`.kiro/steering/`](.kiro/steering). The strategy that made the biggest difference was **conditional inclusion**: `product.md` (vocabulary, verdict rules, honest limits), `tech.md`, and `structure.md` are always in context, but `crew-organs.md` loads **only** when editing a file under `cli/src/crew/`. The agent got the deep per-organ rules exactly when it was working on an organ, and wasn't distracted by them otherwise.

### MCP — Autopsy as a capability, not just a CLI

[`autopsy mcp`](cli/src/mcp.ts) serves the autopsy over the Model Context Protocol (stdio) with three **read-only** tools: `autopsy_project`, `autopsy_package`, and `explain_finding`. This is what let an *agent* reason about supply-chain integrity: instead of the human running a scanner and pasting output, Kiro's agent can ask "is this `node_modules` tampered?" and get a structured verdict — and `explain_finding` answers straight from the catalogue, so the agent's explanation is always consistent with the tool's own rules. Wired in [`.kiro/settings/mcp.json`](.kiro/settings/mcp.json) with the three tools auto-approved.

### Kiro power — one-click best practice for any project

The [`kiro-power/`](kiro-power) bundle ([`plugin.json`](kiro-power/plugin.json), [`mcp.json`](kiro-power/mcp.json), and the [`autopsy` skill](kiro-power/skills/autopsy/SKILL.md)) packages the MCP server plus a skill that teaches an agent *when* to run an autopsy and *how to read each verdict*. Add it from the Powers panel and any Kiro project gains supply-chain verification as a reusable power.

### Which Kiro surface?

Built primarily in the **Kiro IDE** against `.kiro/` specs and steering, with the **agent guard** running across both **Kiro CLI V3** and Claude Code (two different hook plumbing paths — see [Agent guard](#agent-guard)). And Autopsy ships *as* a Kiro agent hook: this repo's own [`.kiro/hooks/guard-shell-commands.json`](.kiro/hooks/guard-shell-commands.json) runs it on every shell command, so the same mechanism protects any project. The forward path is **Kiro Crew**, below.

---

## Autopsy for Kiro Crew: safer autonomous coding

**Kiro Crew lets a crew of agents build autonomously — and that is exactly where an unverified `node_modules` becomes most dangerous.** When a human runs `npm test`, a person is in the loop. When a *crew* of agents clones a repo, installs dependencies, runs the test suite, and executes `npx` tools on their own — around the clock, across many repositories — a single tampered package (a poisoned transitive dependency, a hijacked maintainer release, a malicious take-home repo an agent was pointed at) runs with the crew's full credentials, and no human sees it happen.

Autopsy is built to be that missing safety layer. Its [agent guard](#agent-guard) and runtime shims already **gate every shell command before it runs project code**: they verify `node_modules` against its published true body, rewrite installs to `--ignore-scripts`, re-verify after anything changes the tree, and **refuse to let a MONSTER execute** — in about 0.2 s with a warm cache. The same mechanism that protects a single Kiro or Claude Code session is the mechanism a Crew needs multiplied across agents.

**The roadmap: Autopsy as a native Kiro Crew guardrail**, so an autonomous crew cannot be socially-engineered or supply-chain-attacked into running code that was tampered with after publication. Every agent in the crew inherits the same verdict: *verify what's installed, before it runs.* Autonomous coding gets faster; with Autopsy in front of it, it also gets **safer** — the crew keeps its speed and loses the blind spot.

> Today: a guard and shims for Kiro CLI and Claude Code sessions, plus an MCP server and a Kiro power. Next: wired into Kiro Crew so the whole crew is covered by default.

---

## What it does

Autopsy reconstructs each installed package's **true body** from the signed, published tarball and compares it with the **installed body** in `node_modules`. Four independent examiners (the **crew**) each answer one question and vote:

- **`byte-diff`** — do the installed files match the true body, byte for byte?
- **`script-sniffer`** — was an install script stitched in, and does altered code reach for secrets, shells, or the network?
- **`provenance`** — does the registry's signature vouch for this integrity, and does SLSA provenance bind to *this exact* tarball?
- **`graph-drift`** — does the installed graph match the lockfile (strays, version drift, swapped identities), and is *everything else* Node could load — loose files, folders without a `package.json`, `.bin` links, workspace links — accounted for?

**The vote is deliberately paranoid.** One `critical` finding from any organ makes a **MONSTER** (exit 1). A body that cannot be rebuilt is never a silent pass — it is **UNKNOWN** (`--strict` fails on it). Only a package that rebuilds cleanly *and* draws no critical finding is **ALIVE**.

Legitimate install-time changes are told apart from malice, not flagged as it: `patch-package` patches and esbuild's binary hard-link are recorded as **scars** (warn), and npm's shebang fix and files grown by native builds are **info** — never condemned.

## How it works

```
 dead sources
 lockfile integrity ──┐
 npm cache/registry ──┼──▶ true body ─────────┐
 signature + SLSA   ──┘    (verified tarball)  │     autopsy crew            vote
                                               ├──▶  byte-diff       ──┐
 node_modules/<pkg> ─────▶ installed body ─────┘     script-sniffer  ──┼──▶  ALIVE
                                                     provenance      ──┤     MONSTER
                                                     graph-drift     ──┘     UNKNOWN
```

1. **Dead sources.** The lockfile's integrity (the *ledger*) names the tarball. The bytes come from the npm cache or the registry and are accepted only if they verify. The registry's ECDSA signature and any SLSA provenance must vouch for that same integrity.
2. **The crew.** The four organs above each examine every body.
3. **The vote.** One critical finding → MONSTER. Unrebuildable → UNKNOWN. Otherwise → ALIVE.

## 30-second demo

```sh
npm --prefix cli ci && npm --prefix cli run build
bash cli/scripts/demo.sh
```

It runs a clean install (ALIVE, exit 0), appends one line to `node_modules/is-odd/index.js`, and scans again — now a MONSTER (exit 1) with the exact byte-diff shown at the top of this file.

## Where it runs

Autopsy isn't something you remember to run. It's a gate wherever code is about to execute:

- **A terminal** — `autopsy scan`.
- **CI** — a [GitHub Action](#ci-github-action) that fails the build on a MONSTER and uploads **SARIF 2.1.0** to GitHub code scanning.
- **Any MCP client** — three read-only tools over stdio.
- **Kiro** — MCP settings and a [Kiro power](#kiro-power--one-click-best-practice-for-any-project).
- **AI agents (Kiro & Claude Code)** — an [agent guard](#agent-guard) that verifies `node_modules` before the agent runs project code.

Three opt-in consultants go further: `autopsy seal` pins a trusted install and `--against` holds `node_modules` to it; `--advisories` cross-checks every release against **OSV** malware advisories; `--sarif` writes the Security-tab alerts.

## Install

Node.js 22 or newer. **Live on npm:** [`autopsy-cli`](https://www.npmjs.com/package/autopsy-cli).

```sh
npm i -g autopsy-cli            # installs the `autopsy` command
autopsy scan                    # in any project with a package-lock.json
```

Or without installing, run it from a neutral directory with an absolute path:

```sh
cd ~ && npx --yes autopsy-cli scan /abs/path/to/project
```

You can also install from a clone: `git clone https://github.com/Philotheephilix/kiroween && cd kiroween/cli && npm ci && npm i -g "$(npm pack --silent | tail -n 1)"`.

The project site also serves the packed tarball with its version, size, and sha512 SRI:

```sh
npm i -g https://autopsy-kiro.vercel.app/downloads/autopsy-cli-latest.tgz
```

> **Never run `npx autopsy-cli` from inside the project you are checking.** npx puts that project's `node_modules/.bin` first on `PATH`, so a tampered `node_modules` could replace the scanner — or the `node` its shebang asks for — before a single byte is verified. Run it from a neutral directory with an absolute path, or install globally. Autopsy refuses (exit 2) when it sees that node, itself, or a `PATH` node lives inside the `node_modules` it is about to examine.

## Use

```sh
autopsy scan [dir]       # examine dir (default: .)
  --offline               # npm cache only, no network; unrebuildable bodies are UNKNOWN
  --strict                # UNKNOWN fails too (exit 3)
  --only <name>           # examine one package (repeatable)
  --json                  # one ScanResult JSON document on stdout
  --all --verbose         # list every ALIVE body; show info findings
  --sarif <file>          # also write SARIF 2.1.0 for GitHub code scanning
  --against <seal>        # also hold node_modules to a seal
  --advisories            # also look releases up in OSV's malware advisories
autopsy seal [dir]       # scan, then record the trusted install in autopsy.seal.json
autopsy guard            # agent hook: reads a PreToolUse/PostToolUse event on stdin
autopsy shim install     # node/npm/npx wrappers that verify node_modules first
autopsy mcp              # serve the autopsy over MCP (stdio)
```

Exit codes: `0` no MONSTER · `1` MONSTER · `2` error · `3` UNKNOWN (under `--strict`). More in [`cli/README.md`](cli/README.md).

### CI: GitHub Action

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

Inputs reach the script through `env`, never `${{ }}` interpolation, and node runs without `NODE_OPTIONS`/`NODE_PATH`/preload libraries an earlier step may have exported.

## Agent guard

**Verify what's installed, before it runs.** `autopsy guard` is a hook for AI agents. Before the agent runs a shell command that executes project code (`npm test`, `npm run`, `npx`, `node file.js`, anything in `node_modules/.bin`), it verifies `node_modules` and **blocks the command (exit 2)** if a package was tampered with after publication — telling the agent which package, which finding, one fenced line of evidence, and the remedy. npm installs are rewritten to `--ignore-scripts` and verified once they finish. `ls`, `git`, `cat` pass instantly and silently.

**Runtime shims** cover what a command line hides (`make test`, `./run.sh`, a husky git hook, any `#!/usr/bin/env node` script). `autopsy shim install` writes POSIX `sh` wrappers (`node`, `npm`, `npx`, `yarn`, `pnpm`, …) into `~/.autopsy/shims` (mode 0700). Put first on `PATH`, a shim runs `autopsy shim check` (an absolute `node` on Autopsy's own `dist`, **never project code**) before handing off to the real tool. A MONSTER is refused with exit **126** — the tool never starts. An ALIVE project is exported as `AUTOPSY_SHIM_VERIFIED`, so one check covers a whole command tree — **about 0.2 s with a warm cache on an 818-package tree**.

- **It fails open.** A bug in the guard warns and exits 1, and the command runs — a broken hook must never lock an agent out of its shell. `--fail-closed` blocks instead.
- **The speed cache is a shortcut, not a security boundary.** An ALIVE verdict is reused only while the lockfile and every file's size/mode/times are unchanged (`--max-age`, default 600 s). **MONSTER and UNKNOWN are never cached.**
- **Defence in depth, not a sandbox.** None of this replaces the CI gate.

Wiring for Kiro and Claude Code (and the exact hook JSON) is in [`cli/README.md`](cli/README.md#agent-guard); this repo ships working hooks in [`.kiro/hooks/`](.kiro/hooks) and [`.claude/settings.json`](.claude).

## Finding codes

Every finding has a stable code, an organ, and a severity. One `critical` makes a MONSTER; `warn` is an explainable scar; `info` is context. The catalogue lives in the [`autopsy-crew` design](.kiro/specs/autopsy-crew/design.md), is mirrored in [`cli/src/catalogue.ts`](cli/src/catalogue.ts), and a test fails if the two disagree.

| Organ | critical (makes a MONSTER) |
|---|---|
| `byte-diff` | `FILE_MODIFIED`, `FILE_ADDED`, `FILE_REPLACED_BY_SYMLINK`, `LEDGER_BODY_MISMATCH` |
| `script-sniffer` | `INSTALL_SCRIPT_ADDED`, `INSTALL_SCRIPT_CHANGED`, `IMPLICIT_INSTALL_SCRIPT` |
| `provenance` | `SIGNATURE_INVALID`, `LEDGER_FORGED`, `PROVENANCE_MISMATCH`, `PROVENANCE_SIGNATURE_INVALID` |
| `graph-drift` | `IDENTITY_SWAP`, `BUNDLE_FORGED`, `LINK_FORGED`, `LOOSE_FILE`, `UNLISTED_DIRECTORY`, `BIN_LINK_HIJACKED`, `SHADOW_MODULE`, … |
| `advisories` | `KNOWN_MALWARE` |

Beyond comparing each package to its body, `graph-drift` takes a **census** of every `node_modules` folder at every depth, so nothing Node can `require()` goes unexamined — and it unmasks lockfile flags forged to hide a package from verification (`BUNDLE_FORGED`, `LINK_FORGED`, `INTEGRITY_AMBIGUOUS`). The full table is in [`cli/README.md`](cli/README.md#finding-codes).

## Honest limits

A coroner who overstates the cause of death is useless, so:

- **Malicious as published.** A typosquat or a hijacked maintainer's release matches its own hash. The crew catches post-publication *tampering*, not upstream evil — `--advisories` catches such a release only once an OSV advisory names it.
- **Code that runs first.** A scan triggered by `postinstall` is a convenience; malware can run before it. CI is the trustworthy gate, and only when `npm ci --ignore-scripts` ran before it.
- **npm only.** Lockfile v2/v3. pnpm/yarn/bun projects are *refused* (exit 2), never misjudged.
- **Bytes, not modes.** The crew compares file contents (sha512 + size); the seal additionally records the executable bit.
- **Provenance is partial, by design.** `provenance` verifies the registry signature, the SLSA subject digest, and the DSSE signature against the bundle's own leaf certificate — but **not** the Fulcio certificate chain or Rekor transparency-log inclusion. A forged attestation bundle carrying a self-signed cert is out of scope; run `npm audit signatures` for the full chain.

The full list is in [`cli/README.md`](cli/README.md).

## Repository layout

```
.kiro/               specs (7), steering (4), hooks (4), agents (6), workflow (1), MCP settings
cli/                 the npm package autopsy-cli (binary: autopsy)
  src/               engine (sri, tarball, lockfile, disk, census, cache, registry, reanimate);
                     crew/ (4 organs), consult/ (seal, advisories), catalogue, verdict, scan, gate,
                     render/, mcp, shell + guard (agent hook) + shim (runtime shims), cli, index
  test/              unit tests; test/crew/ per organ; test/properties/ the property-based tests
  scripts/demo.sh    the live tamper demo
web/                 landing site + pitch deck + downloads (Next.js static export)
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

The runtime has exactly one dependency (`diff`). SRI, tar parsing, npm-cache lookup, registry access, signature checks, and the MCP server are implemented in-house.

## License

[MIT](LICENSE)
