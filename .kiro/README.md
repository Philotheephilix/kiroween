# `.kiro` — how Autopsy uses Kiro

Autopsy's Kiro configuration. Built **spec-first** (specs committed before any engine/CLI code, commit `1977b76`). Narrative write-up: [README → Built with Kiro](../README.md#built-with-kiro).

## Specs — [`specs/`](specs) (spec-driven development)

Each spec is `requirements.md` (acceptance criteria in **EARS** form) → `design.md` (architecture + numbered, machine-checkable correctness properties) → `tasks.md` (each task cites its requirements).

| Spec | What it governs |
| --- | --- |
| `reanimation-engine` | Reconstruct each package's *true body* from dead sources (lockfile, npm cache, registry). |
| `autopsy-crew` | The four organs, the finding catalogue, and the verdict rules. |
| `cli-and-ci` | The CLI, output modes, exit codes, and the GitHub Action. |
| `mcp-server` | The MCP tools (`autopsy_project`, `autopsy_package`, `explain_finding`). |
| `landing-site` | The web site. |
| `post-mortem` | SARIF, `seal`, and OSV `advisories`. |
| `agent-guard` | The agent hook and runtime shims. |

Five designs define **28 numbered correctness properties**, each exercised by a `fast-check` test in [`../cli/test/properties/`](../cli/test/properties).

## Steering — [`steering/`](steering)

- `product.md`, `tech.md`, `structure.md` — **always** included.
- `crew-organs.md` — **conditionally** included only when editing files under `cli/src/crew/`.

## Hooks — [`hooks/`](hooks)

- `guard-shell-commands.json` — run `autopsy guard` before/after every shell command (blocks code from a tampered `node_modules`).
- `cli-checks-on-save.json` — typecheck + offline tests on save.
- `autopsy-on-lockfile-save.json` — run an autopsy over MCP on lockfile save.
- `spec-drift-on-stop.json` — flag spec/code drift when the agent stops after editing `cli/src`.

## Custom agents — [`agents/`](agents)

- `coroner.json` — read-only diagnostician (file writes + shell denied); runs autopsies over MCP.
- `byte-diff.json`, `script-sniffer.json`, `provenance.json`, `graph-drift.json` — one maintainer per organ; each may write **only** its own organ source + tests.
- `chief-examiner.json` — orchestrator; reads and **delegates** to the crew via Kiro sub-agents, writing nothing itself.

## Workflows — [`workflows/`](workflows)

- `autopsy-crew.workflow.json` — a declarative multi-agent pipeline: `coroner` convenes → the four organ maintainers verify their organ **in parallel** → `coroner` synthesizes a crew-health verdict. Validate with `validate_workflow` in Kiro.

## Settings — [`settings/`](settings)

- `mcp.json` — the `autopsy` MCP server (three read-only tools), auto-approved for this workspace.
