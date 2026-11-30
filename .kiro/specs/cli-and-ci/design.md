# Design: CLI, live autopsy view and CI gate

## Modules
```ts
// cli/src/scan.ts
export async function scan(opts: ScanOptions): Promise<ScanResult>;
export function planCensus(ledger: Ledger, census: CensusEntry[]): CensusPlan; // census.ts: patients (packages + anomalies), present ledger paths, store links; installed populated later
export function reanimationTarget(p: Patient, recorded?: RecordedLookup): ReanimateTarget; // Req 1.3: identity swap → ledger identity; same name + drift → disk version; stray → disk claim; a claim the ledger pins elsewhere → that integrity
export function fallbackTarget(p: Patient, recorded?: RecordedLookup): ReanimateTarget | undefined; // Req 1.3: drift whose claimed version the registry says does not exist (NOT_FOUND) → the ledger-pinned body (ctx.claimFailure says why)

// cli/src/index.ts: public API
export { scan } from './scan.js'; export * from './types.js';

// cli/src/render/ansi.ts
export interface Style { red(s): string; green(s); yellow(s); dim(s); bold(s); cyan(s); magenta(s) }
export function createStyle(enabled: boolean): Style;
export function colorEnabled(stream: NodeJS.WriteStream, flag?: boolean): boolean; // NO_COLOR / FORCE_COLOR / isTTY
export function stripAnsi(s: string): string;

// cli/src/gate.ts: what the CLI and MCP server decide around a scan (Requirements 1.7–1.10, 3.1)
export class GateError extends Error {}                         // one line, exit 2 / isError
export function locateProject(target: string): { dir: string; requested?: string }; // lockfile path → dir; walk up to the nearest lockfile
export function checkCacheDir(dir: string): void;               // --cache must exist
export function onlyError(result: ScanResult, only: readonly string[], label?: string): string | undefined; // unmatched names + "did you mean"
export function emptyScanError(result: ScanResult): string | undefined; // ledger lists packages, none installed
export function gateResult(result: ScanResult): ScanResult;      // nothing verified (alive 0, monster 0, unknown > 0) ⇒ verdict UNKNOWN

// cli/src/render/report.ts
export interface ReportOptions { style: Style; all?: boolean; verbose?: boolean; width?: number /* TTY: fit rule + summaries */; agent?: boolean /* MCP: no rule, no CLI flags */ }
export type Headline = Verdict | 'UNVERIFIED';
export function headline(result: ScanResult): Headline;          // ALIVE with unknown > 0 ⇒ UNVERIFIED
export function formatHeader(info: { version: string; root: string; lockfile: string; lockfileVersion: number; total: number; offline: boolean }, o: ReportOptions): string;
export function formatPatient(r: PatientResult, o: ReportOptions): string;   // block or one-liner
export function formatVerdict(result: ScanResult, o: ReportOptions): string;
export function formatReport(result: ScanResult, o?: ReportOptions): string; // header + patients + absent(missing only) + verdict; plain style by default

// cli/src/render/live.ts
export function createLiveView(stream: NodeJS.WriteStream, o: ReportOptions & { version: string }): { onEvent(e: ScanEvent): void; stop(): void };

// cli/src/render/github.ts
export function githubAnnotations(result: ScanResult, opts?: { workspace?: string; root?: string }): string[];
export function githubStepSummary(result: ScanResult, opts?: { workspace?: string; root?: string }): string;
export function githubError(message: string): string;            // ::error for an exit-2 failure

// cli/src/cli.ts: #!/usr/bin/env node
export async function main(argv: string[], io?: { stdout; stderr; env }): Promise<number>;
```

## Report format (plain, colour removed)
```
⚰  Dependency Guard 0.1.0 · autopsy of /tmp/depguard-demo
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
VERDICT ☠ MONSTER · 1 monster · 1 alive · 0 unknown · 2 examined in 0.42s
Something was stitched into node_modules after publication. Reinstall with `npm ci` and find out how it got there.
```
Glyphs: patient `☠ MONSTER` red bold, `✓ ALIVE` green, `? UNKNOWN` yellow. The overall label is `? UNVERIFIED` (yellow bold) when the verdict is ALIVE but some bodies are UNKNOWN, e.g. `VERDICT ? UNVERIFIED · 0 monster · 57 alive · 1 unknown · 58 examined in 0.40s`. The rule is 56 cells, or the terminal width minus one when narrower. Organ `✗` red, `✓` green, `·` dim. Finding severity markers: `✗` critical (red), `~` warn (yellow), `i` info (dim, only with `--verbose`). Evidence lines are indented under their finding and capped at 12 lines.

Next-step sentences:
- ALIVE: `Every examined body matches what was published.`
- MONSTER: as above.
- UNKNOWN (strict): `Some bodies could not be reanimated; run online or warm the npm cache (npm ci) and retry.`
- UNVERIFIED: `No monsters, but N bodies could not be reanimated: run online or warm the npm cache (npm ci) and retry, or pass --strict to fail on them.` (MCP: `set strict: true`.)
- Nothing verified: `Nothing was verified: no true body could be reanimated[ from the npm cache]. Run online or warm the npm cache (npm ci) and retry.`

## Live view
Header, then a redrawn region (≤ 8 lines): a progress bar `▰▰▰▱▱▱ 37/342 · ☠ 0 · ? 1`, then ≤ 6 rows `name@version   bytes ✓  scripts ◌  provenance ◌  graph ◌`. Pending is `◌` (dim). Redraws are throttled to 50 ms with `\r\x1b[nA\x1b[0J` (the `\r` undoes a `^C` echo or a stray keystroke). A scan with nothing to examine prints nothing live; `cli.ts` prints the plain report instead. Finished blocks print above the region (clear region → print block → redraw). `stop()` clears the region. The final verdict is printed by `cli.ts` via `formatVerdict`.

## CLI arguments
Parsed with `node:util` `parseArgs`. The positional `scan` is optional, `mcp` switches to the MCP server, and `help`/`version` are commands too. Flags: `--offline --json --report --only (multiple) --strict --all --verbose --concurrency --registry --cache --no-color -v/--version -h/--help`. A usage error exits 2 with one line, `depguard: unknown option --bogus (run depguard --help)`; parseArgs error codes are mapped to short wording.

After the scan, `cli.ts` refuses an unmatched `--only` and an empty install (`gate.ts`, exit 2), applies `gateResult`, writes `--report`, prints, then annotates GitHub. The entry point listens for stdout `error`: EPIPE waits for the exit code and exits with it; anything else is one line and exit 2. `uncaughtException`/`unhandledRejection` are one line and exit 2.

## GitHub Action (`action.yml`)
Composite. Step 1 runs `npm ci --prefix "$GITHUB_ACTION_PATH/cli" --no-audit --no-fund --ignore-scripts` with the npm that sits beside the resolved `node` (never one from `PATH`), then builds with that node running `tsc -p tsconfig.build.json` directly, so no npm script shell is involved, all without `NODE_OPTIONS`, `NODE_PATH` or preload libraries. Step 2 (`id: autopsy`) runs `node "$GITHUB_ACTION_PATH/cli/dist/cli.js" scan "$INPUT_PATH" [--offline] [--strict] $ARGS --report "$RUNNER_TEMP/dependency-guard-report.json"`, then writes `verdict`, `monster`, `alive`, `unknown` and `report` to `$GITHUB_OUTPUT` from that report (`verdict=ERROR` and empty values when there is none) and exits with the CLI's code. Inputs are passed through `env`, never interpolated into the script.

## Correctness properties
- **Property 1: JSON mode is pure JSON.** *For any* scan result, `--json` output parses with `JSON.parse` and deep-equals `gateResult(result)`, or is empty with exit 2 when the scan is refused. **Validates: Requirement 2.6**
- **Property 2: Colourless means colourless.** *For any* scan result, `formatReport` with colour disabled contains no ESC byte. **Validates: Requirement 2.2**
- **Property 3: Every monster is named.** *For any* scan result, every MONSTER patient's `name@version` appears in `formatReport` output and in `githubAnnotations`. **Validates: Requirements 2.3, 4.1**
- **Property 4: Exit code agrees with verdict.** *For any* results and strict flag, `exitCodeFor(overallVerdict(results, strict))` is 1 iff some patient is MONSTER, and `main` exits 3 iff there is no MONSTER, some UNKNOWN, and either `--strict` or no ALIVE. **Validates: Requirement 3.1**
- **Property 5: UNKNOWN is never shown as ALIVE.** *For any* scan result, the report's verdict line and the step summary's heading say ALIVE iff no patient is UNKNOWN and the verdict is ALIVE. **Validates: Requirements 2.5, 4.1**

## Untrusted output (security)
- `render/report.ts` `visible()` escapes C0/C1 controls (`\xNN`) and BiDi/format characters (`\uNNNN`); `clean()` adds the workflow-command guard (leading `::` → `\::`, `##[` → `##\[`). Every renderer passes untrusted text through one of them.
- `render/github.ts`: `code()` and `codeBlock()` apply `visible()`; `cell()` also backslash-escapes `\ ` * [ ] ! |` and HTML-escapes `& < >`; `html()` is for `<summary>`.
- `cli.ts`: outside `--json`, GitHub mode prints `::stop-commands::<token>` (16 random bytes, hex) before anything else and `::<token>::` in a `finally`, then the annotations. `safeJson()` writes `--json` and `--report`.
- `gate.ts` `checkLauncher(root, { execPath, self, pathEnv })` runs after `locateProject` (CLI) and per autopsy call (MCP).
- `action.yml` resolves `NODE="$(command -v node)"` once per step, refuses one inside `$GITHUB_WORKSPACE`, and runs node and npm through `clean() { env -u NODE_OPTIONS -u NODE_PATH -u NODE_EXTRA_CA_CERTS -u NODE_REPL_EXTERNAL_MODULE -u LD_PRELOAD -u LD_LIBRARY_PATH -u DYLD_INSERT_LIBRARIES "$@"; }`.

