---
inclusion: always
---

# Repository structure

```
.kiro/                 specs, steering, hooks, custom agents, MCP settings (this folder)
cli/                   the npm package `dependency-guard` (binary: depguard)
  src/types.ts         the shared contract; every module codes against it
  src/sri.ts           Subresource-Integrity parse/verify (sha512/384/256/1)
  src/tarball.ts       gunzip + tar reader (ustar, pax, GNU long names), path-safe
  src/lockfile.ts      package-lock / shrinkwrap v2/v3 → Ledger; refuses pnpm/yarn/bun layouts (exit 2)
  src/disk.ts          node_modules walker → InstalledBody, package listing, census survey (surveyNodeModules)
  src/census.ts        census → patients: packages, anomalies (loose files, unlisted folders, links, .bin), .store links
  src/cache.ts         npm cache (_cacache content-v2) lookup by integrity
  src/registry.ts      registry client: version manifests, keys, attestations, tarballs
  src/reanimate.ts     dead sources → verified Body
  src/patches.ts       patch-package patches → PackagePatch[]
  src/crew/            the autopsy crew: byte-diff, script-sniffer, provenance, graph-drift
  src/verdict.ts       pure vote → verdict functions
  src/scan.ts          orchestrator: ledger + census → patients → crew → ScanResult
  src/render/          terminal report, live TTY view, GitHub annotations
  src/mcp.ts           MCP server (stdio, JSON-RPC 2.0)
  src/cli.ts           argument parsing and exit codes
  test/                unit tests; test/properties/ holds the property-based tests
  scripts/demo.sh      the live tamper demo
web/                   Next.js landing + downloads (static export)
kiro-power/            Kiro power: install Dependency Guard's MCP + skill into Kiro
action.yml             GitHub Action (composite) running the autopsy in CI
.github/workflows/     CI (tests, tamper e2e, dogfood) and Pages deploy
```

Conventions: POSIX paths in every data structure; absolute paths only at I/O boundaries. Tests mirror source names (`src/sri.ts` ↔ `test/sri.test.ts`).
