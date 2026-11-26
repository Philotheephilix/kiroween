---
inclusion: always
---

# Tech steering

## Stack
- **CLI** (`cli/`, npm package `dependency-guard`, binary `depguard`): TypeScript, ESM, Node ≥ 22, compiled with `tsc` to `dist/`.
- **Runtime dependencies: exactly one (`diff`)**. A supply-chain tool must keep its own supply chain tiny. SRI hashing, tar parsing, npm-cache lookup, registry access (global `fetch`), signature verification (`node:crypto`) and the MCP server are all implemented in-house.
- **Tests:** `vitest` + `fast-check` (property-based). Property tests live in `cli/test/properties/` and each one names the spec property it checks.
- **Landing site** (`web/`): Next.js (App Router), static export, plain CSS, fonts via `@fontsource`. No UI framework.

## Why a crew of examiners, not a monolith
- Each organ has one question and one owner, so it can be tested in isolation with synthetic bodies.
- Organs never share mutable state. They receive the same read-only `ExamContext` and return an `OrganReport`.
- The verdict is a pure function of the reports (`verdict.ts`), so it is property-testable: one condemning organ ⇒ MONSTER, always.
- Adding an organ means adding a file to `cli/src/crew/` and one entry to `CREW`. No orchestrator change.

## Rules
- Determinism: the same disk + ledger + sources ⇒ the same `ScanResult` (excluding `durationMs`). No `Math.random`, no wall-clock in findings.
- Never mutate user state: no writes to `node_modules`, the npm cache, or the lockfile.
- Never follow symlinks inside package directories. Report them.
- Network is optional: `--offline` must work from the npm cache alone and must say **UNKNOWN** rather than guess.
- Every finding has a stable `code` (catalogue in `.kiro/specs/autopsy-crew/design.md`, as data in `cli/src/catalogue.ts`). Renderers and the MCP server only ever read `ScanResult`.
- Exit codes: `0` ALIVE (also `? UNVERIFIED`: no MONSTER, some UNKNOWN), `1` MONSTER, `2` error, `3` UNKNOWN (under `--strict`, or when not a single body could be verified).
- Keep files small and named after what they do. No `utils/` junk drawer.
