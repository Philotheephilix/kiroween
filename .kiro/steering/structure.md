---
inclusion: always
---

# Repository structure

```
.kiro/                 specs, steering, hooks (incl. guard-shell-commands: autopsy guard --shim before shell commands, guard after them), custom agents, MCP settings (this folder)
.claude/settings.json  Claude Code hooks: SessionStart `shim session-start` (shims on PATH via CLAUDE_ENV_FILE), the same autopsy guard before and after Bash commands (runs cli/dist)
cli/                   the npm package `autopsy-cli` (binary: autopsy)
  src/types.ts         the shared contract; every module codes against it
  src/sri.ts           Subresource-Integrity parse/verify (sha512/384/256/1)
  src/tarball.ts       gunzip + tar reader (ustar, pax, GNU long names), path-safe, inflation caps
  src/lockfile.ts      package-lock / shrinkwrap v2/v3 → Ledger; refuses pnpm/yarn/bun layouts (exit 2)
  src/disk.ts          node_modules walker → InstalledBody, package listing, census survey (surveyNodeModules)
  src/census.ts        census → patients: packages, anomalies (loose files, unlisted folders, links, .bin), .store links
  src/cache.ts         npm cache (_cacache content-v2) lookup by integrity
  src/registry.ts      registry client: version manifests, keys, attestations, tarballs
  src/reanimate.ts     dead sources → verified Body
  src/patches.ts       patch-package patches → PackagePatch[]
  src/crew/            the autopsy crew: index.ts (CREW, fixed order), byte-diff, script-sniffer,
                       provenance, graph-drift, shared.ts (defineExaminer, resolution, install scripts, printable)
  src/catalogue.ts     every finding code: organ, severity, meaning, remedy (mirrors the autopsy-crew design table)
  src/verdict.ts       pure vote → verdict functions, exit codes
  src/scan.ts          orchestrator: ledger + census → patients → crew → ScanResult
  src/gate.ts          around a scan: project lookup, launcher refusal, --cache/--only checks, empty scan, nothing verified ⇒ UNKNOWN
  src/render/          ansi.ts (colour), report.ts (plain report), live.ts (TTY view), github.ts (annotations, step summary)
  src/mcp.ts           MCP server (stdio, JSON-RPC 2.0)
  src/shell.ts         shell command reader for the guard: steps that run project code / install, the directories a command works in, the --ignore-scripts rewrite
  src/guard.ts         `autopsy guard`: the Kiro / Claude Code PreToolUse+PostToolUse hook (verify before code runs, re-verify after any command that changed node_modules,
                       fail open, ALIVE speed cache in $TMPDIR, the --shim PATH prefix for Kiro) and `autopsy shim check` (what a runtime shim asks)
  src/shim.ts          `autopsy shim`: runtime shims (POSIX sh node/npm/npx/… wrappers in ~/.autopsy/shims), install/uninstall/status, session-start (CLAUDE_ENV_FILE), the PATH line
  src/cli.ts           argument parsing, output modes and exit codes
  src/index.ts         public API (scan, formatReport, createStyle, CATALOGUE, types)
  src/version.ts       version read from package.json
  test/*.test.ts       unit tests, one per module (render/report.ts and live.ts ↔ render.test.ts, render/github.ts ↔ github.test.ts), plus e2e.test.ts;
                       guard.test.ts drives `autopsy guard` and `autopsy shim check` end to end on fixture projects;
                       shim.test.ts runs the generated shims for real in /bin/sh (fake tools on PATH, a stand-in check; the built CLI when present)
  test/crew/           one test per organ, shared.test.ts, catalogue.test.ts (design table = catalogue.ts),
                       real-world.test.ts, provenance.live.test.ts (live registry)
  test/properties/     property-based tests (fast-check), each naming the spec property it checks
  test/helpers/        synthetic bodies, fake signed registry (bodies.ts) and tarball builders (tarballs.ts)
  scripts/demo.sh      the live tamper demo
web/                   Next.js landing + downloads (static export)
  app/sections/        the page's plates; HowItWorks.tsx checks the codes it names against the CLI catalogue at build time
  app/components/      Field.tsx (the living dot field), diagrams/ (shared with the pitch deck in app/pitch/)
  scripts/             pack-cli.mjs (tarball, release.json, catalogue.json), record-demo.mjs (demo-run.json)
  test/                node --test unit tests (replay, ansi)
kiro-power/            Kiro power: install Autopsy's MCP + skill into Kiro
action.yml             GitHub Action (composite) running the autopsy in CI
.github/workflows/     ci.yml (tests, tamper demo, dogfood, site build) and pages.yml (Pages deploy)
```

Conventions: POSIX paths in every data structure; absolute paths only at I/O boundaries. Tests mirror source names (`src/sri.ts` ↔ `test/sri.test.ts`, `src/crew/byte-diff.ts` ↔ `test/crew/byte-diff.test.ts`).
