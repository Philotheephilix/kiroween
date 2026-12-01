# Design: Agent guard

```ts
// cli/src/shell.ts: the command reader (pure; never executes, never throws)
export type Flavor = 'posix' | 'powershell';
export interface Step {
  kind: 'runs-code' | 'installs';
  manager: 'npm' | 'yarn' | 'pnpm' | 'bun' | 'node';
  dir: string;              // absolute: where the step runs
  text: string;             // the segment, for messages
  ignoresScripts?: boolean; // npm installs
  insertAt?: number;        // npm installs at top level: offset after the subcommand
  thenRuns?: boolean;       // npm install-test / it / cit
}
export function classifyCommand(command: string, cwd: string, home?: string, flavor?: Flavor): Step[];
export function commandKind(steps: readonly Step[]): 'runs-code' | 'installs' | 'other';
export function rewriteInstalls(command: string, steps: readonly Step[]): string | undefined;
export function mentionsNode(text: string): boolean;
export const MANAGERS: readonly string[]; export const RUNNERS: ReadonlySet<string>;

// cli/src/guard.ts: the hook
export const GUARD_EXIT = { ALLOW: 0, WARN: 1, BLOCK: 2 };
export function runGuard(argv: readonly string[], io: GuardIo): Promise<number>; // never throws
export function fingerprint(root: string): string | undefined;
// cli/src/cli.ts: `autopsy guard …` → runGuard; failureCode(argv) is the exit code of a run that dies (1, or 2 under --fail-closed)
```

## The reader
`lex()` is a single pass over the text producing segments of words. Each word keeps its unquoted text, its raw span in the source (for the rewrite) and a `dynamic` flag (it holds `$VAR`, `$(…)` or backticks). Separators end a segment; `>`/`<` operators drop their target word and a leading fd number; `$(…)`, backticks and `<(…)` are read with depth and quote tracking and their text is classified again (depth ≤ 8, beyond which any mention of node counts as running code). An unterminated quote or substitution marks the text incomplete: if it mentions node and nothing else ran code, it counts as running code.

`classifySegment()` strips keywords, assignments and wrappers (with the option words that take a value), then dispatches on the command name (basename, lower-case, without `.cmd/.exe/.bat/.ps1`): `cd`/`pushd`/`popd` move the context's directory; `npm` reads global options to its subcommand and the subcommand tables (installs, safe, everything else runs code); `npx`/`pnpx`/`bunx` run code; `node` runs code unless only `-v/--help`; yarn/pnpm/bun have their own tables; a path under `node_modules/` runs code in the folder above it; `RUNNERS` run code; shells, PowerShell, `cmd /c`, `eval` and `find -exec` recurse; `HARMLESS` commands (echo, git, grep, cat, …) never run their arguments; any other command with a manager word among its arguments runs code. A rewrite target is the end offset of the npm subcommand word (or of `fix` in `npm audit fix`), recorded only for top-level segments.

## Decisions
| Event | Command | Result | Exit | Output |
|---|---|---|---|---|
| any | not a shell call, or no step | allow | 0 | none |
| pre | npm install, then code | block | 2 | stderr: run the install alone with `--ignore-scripts`, then the rest |
| pre | runs code | MONSTER | 2 | stderr: concise, fenced evidence, remedy |
| pre | runs code | UNKNOWN | 1 (2 `--strict`) | stderr warning |
| pre | runs code | ALIVE / nothing to verify | 0 | none |
| pre | npm install lacking `--ignore-scripts` | Kiro V3, Claude Code, `--rewrite` | 0 | stdout: `hookSpecificOutput.updatedInput` |
| pre | npm install lacking `--ignore-scripts` | older Kiro, other host, in a quoted string | 2 | stderr: the command to rerun |
| pre | yarn/pnpm/bun install | allow | 1 | stderr: not verified |
| post | npm install that did not fail | ALIVE | 0 | stdout line (Claude Code: `additionalContext`) |
| post | npm install that did not fail | MONSTER | 2 | stdout and stderr |
| post | npm install that did not fail | UNKNOWN | 1 (2 `--strict`) | stdout and stderr |
| any | the guard itself fails | fail open | 1 (2 `--fail-closed`) | stderr |

A MONSTER blocks before a rewrite is considered; a rewrite that is printed carries the UNKNOWN warnings on stderr (exit 0 is needed for the structured decision).

**Why "ask", not "allow", for Kiro.** Kiro documents `allow` as skipping the permission prompt the call would otherwise show. A hook that adds `--ignore-scripts` should not also approve an `npm install <anything>` the user would have been asked about, so the guard answers `ask` (the prompt is kept) and only `--allow-rewrite` sends `allow`. Claude Code applies `updatedInput` without a decision and evaluates its permission rules against the new input, so the guard sends none there.

**Why fail open.** A hook that exits 2 on its own bug blocks every shell command the agent tries, with no way out but editing the hook. The guard is a convenience in front of the real gate (CI with `npm ci --ignore-scripts`), so an internal failure is a visible warning (exit 1). `--fail-closed` is there for setups that prefer the opposite. The entry point sets the same code for a run that dies before deciding (uncaught exception, lost promise, a stdout write error).

**Verification.** `verify(root)` runs `checkLauncher` (a guard that lives in the tree it verifies is reported as UNKNOWN), reads the speed cache, then `scanProject`: `scan({offline: true})`, then, for the patients whose reanimation failed with `OFFLINE_CACHE_MISS` or `NO_INTEGRITY` and unless `--offline`, `scan({offline: false, only: names})`; those patients are replaced by id, and verdict and summary recomputed (`verdict.ts`). `LedgerError` and `GateError` become UNKNOWN with the message; anything else is an internal error (fail open).

**Speed cache.** `fingerprint(root)` hashes what Requirement 6.1 lists: one `lstat` per entry and one `readdir` per folder, about 0.15 s for the 30,000 entries of an 818-package tree, against seconds for a scan. A first design keyed only the top level (each package folder and its `package.json`); it let an appended line in `index.js` ride on a cached ALIVE for ten minutes, since appending to a file moves neither its folder's times nor its `package.json`. The full walk closes that: a write moves the file's ctime, which no unprivileged process can set back. Folder times are left out (a folder is described by its listing), so a tool writing `node_modules/.cache` does not invalidate the key. It is taken before the scan and again after; a record is written only when both match and the scan was ALIVE with no UNKNOWN. The folder and file must be real, owned by the user and closed to group and others (POSIX), so another local user cannot plant an ALIVE verdict in a shared temp directory.

## Correctness properties
- **Property 1: The reader never throws.** *For any* string and either flavour, `classifyCommand` returns. **Validates: Requirements 2.7, 1.4**
- **Property 2: No trigger, no step.** *For any* command that names no package manager, node, `node_modules` or known runner, `classifyCommand` returns no step (the command is "other"). **Validates: Requirements 2.3c, 2.4**
- **Property 3: A rewrite only inserts `--ignore-scripts`.** *For any* command built from npm installs and other commands, `rewriteInstalls` inserts exactly one ` --ignore-scripts` per npm install that lacked it, every npm install in the result skips scripts, and the steps (kind, manager, directory) are unchanged. **Validates: Requirement 4.1**
- **Property 4: The hook contract.** *For any* stdin, `runGuard` resolves to 0, 1 or 2, and to 1 (or 2 under `--fail-closed`) whenever it does not allow. **Validates: Requirements 1.4, 3, 4**

## Testing
- `test/shell.test.ts`: a table of real commands (compound commands, env prefixes, `--prefix`, `cd`, quoted arguments, substitutions, `sh -c`, Windows paths, PowerShell, harmless lookalikes), directories, rewrites.
- `test/guard.test.ts`: real fixture projects (lockfile, `node_modules`, a private npm cache built from real tarballs; a registry double for the online pass, no network): tampered `npm test` blocks with the evidence; clean allows; `ls` never scans; installs are rewritten with every field kept, or blocked for hosts that cannot take a rewrite; Claude Code events; PostToolUse; failing open and `--fail-closed`; cache hits, invalidation, `--max-age`, MONSTER never cached, corrupt and group-writable caches ignored.
- `test/properties/guard.prop.test.ts`: Properties 1–4.
