# AGENTS.md

Orientation for AI coding agents and reviewing agents. Full story: [`README.md`](README.md).

## What this is

**Autopsy** — an autopsy for `node_modules`. It rebuilds every installed npm package from its **signed published source** and rules the copy on disk **ALIVE** (matches what was published) or a **MONSTER** (something was stitched in after publication). Kiroween 2026, Frankenstein category. Live on npm: https://www.npmjs.com/package/autopsy-cli

## Repository map

- `cli/` — the npm package `autopsy-cli` (binary `autopsy`). Source in `cli/src/`, tests in `cli/test/`.
  - `cli/src/crew/` — the four examiner organs: `byte-diff`, `script-sniffer`, `provenance`, `graph-drift`.
  - `cli/src/consult/` — the consultants: `seal`, `advisories`.
  - `cli/src/{sri,tarball,lockfile,disk,census,cache,registry,reanimate}.ts` — the reanimation engine.
  - `cli/src/{scan,gate,verdict,catalogue}.ts` + `cli/src/render/` — scan, verdict, reporting (ANSI/GitHub/SARIF).
  - `cli/src/{mcp,shell,guard,shim}.ts` — MCP server, agent guard, runtime shims.
  - `cli/test/properties/` — property-based tests (fast-check); `cli/test/crew/` — per-organ tests.
- `.kiro/` — Kiro specs, steering, hooks, custom agents, workflows, MCP settings → see [`.kiro/README.md`](.kiro/README.md).
- `web/` — landing site + pitch deck (Next.js static export).
- `kiro-power/` — the Kiro power (MCP server + `autopsy` skill).
- `action.yml` — the GitHub Action (composite).

## Build, test, run

```sh
cd cli
npm ci
npm run typecheck
AUTOPSY_OFFLINE_TESTS=1 npm test     # offline skips the network/registry tests
npm run build                        # produces dist/cli.js
node dist/cli.js scan /abs/path/to/project
DEMO_NONINTERACTIVE=1 bash scripts/demo.sh   # the live tamper demo (ALIVE -> MONSTER)
```

The runtime has **exactly one dependency** (`diff`); SRI, tar parsing, npm-cache lookup, registry access, signature verification and the MCP server are all implemented in-house.

## How Kiro was used

Built **spec-first** (specs committed before code: `1977b76`). Full write-up: [README → Built with Kiro](README.md#built-with-kiro). Artifact index: [`.kiro/README.md`](.kiro/README.md).

## Conventions

- Node.js 22+, ESM, TypeScript. npm lockfiles v2/v3 only (pnpm/yarn/bun are refused, not misjudged).
- Findings live in a catalogue: `cli/test/crew/catalogue.test.ts` fails the build if the `autopsy-crew` design table and `cli/src/catalogue.ts` disagree — keep them in sync.
- One `critical` finding from any organ makes a MONSTER; an unrebuildable body is UNKNOWN, never a silent pass.
