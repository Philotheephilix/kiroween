# Design: CLI, live autopsy view and CI gate

## Modules
```ts
// cli/src/scan.ts
export async function scan(opts: ScanOptions): Promise<ScanResult>;
export function planCensus(ledger: Ledger, census: CensusEntry[]): CensusPlan; // census.ts: patients (packages + anomalies), present ledger paths, store links; installed populated later
export function reanimationTarget(p: Patient): ReanimateTarget; // Req 1.3: identity swap → ledger identity; same name + drift → disk version, no integrity; stray → disk claim

// cli/src/index.ts: public API
export { scan } from './scan.js'; export * from './types.js';

// cli/src/render/ansi.ts
export interface Style { red(s): string; green(s); yellow(s); dim(s); bold(s); cyan(s); magenta(s) }
export function createStyle(enabled: boolean): Style;
export function colorEnabled(stream: NodeJS.WriteStream, flag?: boolean): boolean; // NO_COLOR / FORCE_COLOR / isTTY
export function stripAnsi(s: string): string;

// cli/src/render/report.ts
export interface ReportOptions { style: Style; all?: boolean; verbose?: boolean }
export function formatHeader(info: { version: string; root: string; lockfile: string; lockfileVersion: number; total: number; offline: boolean }, o: ReportOptions): string;
export function formatPatient(r: PatientResult, o: ReportOptions): string;   // block or one-liner
export function formatVerdict(result: ScanResult, o: ReportOptions): string;
export function formatReport(result: ScanResult, o: ReportOptions): string;  // header + patients + absent(missing only) + verdict

// cli/src/render/live.ts
export function createLiveView(stream: NodeJS.WriteStream, o: ReportOptions & { version: string }): { onEvent(e: ScanEvent): void; stop(): void };

// cli/src/render/github.ts
export function githubAnnotations(result: ScanResult): string[];
export function githubStepSummary(result: ScanResult): string;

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
Glyphs: patient `☠ MONSTER` red bold, `✓ ALIVE` green, `? UNKNOWN` yellow. Organ `✗` red, `✓` green, `·` dim. Finding severity markers: `✗` critical (red), `~` warn (yellow), `i` info (dim, only with `--verbose`). Evidence lines are indented under their finding and capped at 12 lines.

Next-step sentences:
- ALIVE: `Every examined body matches what was published.`
- MONSTER: as above.
- UNKNOWN (strict): `Some bodies could not be reanimated; run online or warm the npm cache (npm ci) and retry.`

## Live view
Header, then a redrawn region (≤ 8 lines): a progress bar `▰▰▰▱▱▱ 37/342 · ☠ 0 · ? 1`, then ≤ 6 rows `name@version   bytes ✓  scripts ◌  provenance ◌  graph ◌`. Pending is `◌` (dim). Redraws are throttled to 50 ms with `\x1b[nA\x1b[0J`. Finished blocks print above the region (clear region → print block → redraw). `stop()` clears the region. The final verdict is printed by `cli.ts` via `formatVerdict`.

## CLI arguments
Parsed with `node:util` `parseArgs`. The positional `scan` is optional and `mcp` switches to the MCP server. Flags: `--offline --json --only (multiple) --strict --all --verbose --concurrency --registry --cache --no-color -v/--version -h/--help`. Unknown flags exit with code 2 plus usage.

## GitHub Action (`action.yml`)
Composite. Step 1 runs `npm ci --prefix "$GITHUB_ACTION_PATH/cli" --no-audit --no-fund && npm run build --prefix "$GITHUB_ACTION_PATH/cli"`. Step 2 runs `node "$GITHUB_ACTION_PATH/cli/dist/cli.js" scan "$INPUT_PATH" [--offline] [--strict] $ARGS`. Inputs are passed through `env`, never interpolated into the script.

## Correctness properties
- **Property 1: JSON mode is pure JSON.** *For any* scan result, `--json` output parses with `JSON.parse` and deep-equals the result. **Validates: Requirement 2.6**
- **Property 2: Colourless means colourless.** *For any* scan result, `formatReport` with colour disabled contains no ESC byte. **Validates: Requirement 2.2**
- **Property 3: Every monster is named.** *For any* scan result, every MONSTER patient's `name@version` appears in `formatReport` output and in `githubAnnotations`. **Validates: Requirements 2.3, 4.1**
- **Property 4: Exit code agrees with verdict.** *For any* results and strict flag, `exitCodeFor(overallVerdict(results, strict))` is 1 iff some patient is MONSTER. **Validates: Requirement 3.1**
