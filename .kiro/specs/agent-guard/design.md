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
export function readCommand(command: string, cwd: string, home?: string, flavor?: Flavor): { steps: Step[]; dirs: string[] }; // dirs: start, cd/pushd/env -C, --prefix/--cwd/-C
export function commandKind(steps: readonly Step[]): 'runs-code' | 'installs' | 'other';
export function rewriteInstalls(command: string, steps: readonly Step[]): string | undefined;
export function mentionsNode(text: string): boolean;
export const MANAGERS: readonly string[]; export const RUNNERS: ReadonlySet<string>;

// cli/src/guard.ts: the hook
export const GUARD_EXIT = { ALLOW: 0, WARN: 1, BLOCK: 2 };
export function runGuard(argv: readonly string[], io: GuardIo): Promise<number>; // never throws
export function runShimCheck(argv: readonly string[], io: GuardIo): Promise<number>; // `autopsy shim check`: 0 run, 2 MONSTER, 1 failed; never throws
export function fingerprint(root: string, maxEntries?: number): string | undefined; // undefined past maxEntries

// cli/src/shim.ts: the runtime shims (no guard import: guard.ts uses it for --shim)
export const SHIM_TOOLS: readonly ['node', 'nodejs', 'npm', 'npx', 'yarn', 'yarnpkg', 'pnpm', 'pnpx', 'corepack', 'bun', 'bunx'];
export const SHIM_EXIT_BLOCK = 126;
export function shimScript(spec: { tool: string; dir: string; node: string; cli: string }): string; // POSIX sh
export function ensureShims(opts: { dir: string; node: string; cli: string; pathEnv: string }): { dir: string; tools: string[]; written: string[]; removed: string[] };
export function removeShims(dir: string): string[];
export function shimState(dir: string, pathEnv: string): ShimState;
export function shimPathLine(dir: string): string | undefined;      // export PATH="<dir>:${PATH#<dir>:}"
export function withShimPath(command: string, dir: string): string | undefined; // "<line>; <command>", idempotent
export function runShim(argv: readonly string[], io: ShimIo): number; // install | uninstall | status | session-start
// cli/src/cli.ts: `autopsy guard …` → runGuard; failureCode(argv) is the exit code of a run that dies (1, or 2 under --fail-closed)
```

## The reader
`lex()` is a single pass over the text producing segments of words. Each word keeps its unquoted text, its raw span in the source (for the rewrite) and a `dynamic` flag (it holds `$VAR`, `$(…)` or backticks). Separators end a segment; `>`/`<` operators drop their target word and a leading fd number; `$(…)`, backticks and `<(…)` are read with depth and quote tracking and their text is classified again (depth ≤ 8, beyond which any mention of node counts as running code). An unterminated quote or substitution marks the text incomplete: if it mentions node and nothing else ran code, it counts as running code.

**Heredocs (Requirement 2.8).** A real session had `cat > /tmp/x.sh <<'EOF'` / `npm install foo` / `EOF` rewritten inside the body (the file it wrote was corrupted) and python heredocs mentioning npm blocked. `lex()` now records each `<<` operator's delimiter (`readHeredoc`: quotes and backslashes removed, `<<-`, `<<''` is a real empty delimiter; an unreadable one falls back to the old redirection reading) and, at the next unquoted newline, skips the bodies in order up to their terminator lines (`readBodies`; unterminated: the rest), returning their spans. `readParen` skips bodies the same way, so `git commit -m "$(cat <<'EOF' … don't (x) … EOF
)"` ends at the right `)`. Bodies are never lexed, so no step, `insertAt` or directory can come from them, and both rewrites (an insertion at a top-level word, a prefix) leave them byte for byte (Property 8). What still runs is still read: an unquoted body's `$(…)` and backticks (the shell expands them before the command reads the body; a markdown `` `npm test` `` in `cat <<EOF` really runs), and a body that is a shell's stdin. The second is decided per level: a shell with no `-c` (or a shell word in an unknown command's arguments, `ssh host bash`) sets `feedsShell`, and every body of that text is then classified as a script, nested (never rewritten). This over-approximates on purpose (`cat <<EOF > a; bash b.sh` reads the body too): a body piped through `cat | sh` is code, and reading it as a script gives runs-code exactly when it runs project code (`cat <<EOF | sh` / `ls` stays other), as `sh -c` does. `sh -c "$(…)"` and `eval "$(…)"` with a mention of node count as running code, since their script is not known. `((…))` is read with heredocs off (there `<<` is a shift) and its text classified as commands, as bash falls back to subshells. PowerShell has no heredocs.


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
| pre `--shim` | any command, Kiro V3 (or `--rewrite`), POSIX | allow (after the checks above) | 0 | stdout: `updatedInput` with the PATH prefix, `"ask"` |
| post | any command whose projects' fingerprint did not change (pre record), or equals the last judged one (no pre record) | allow | 0 | none |
| post | any command that changed `node_modules` | MONSTER | 2 | stdout and stderr: ``changed during `<cmd>` ``, packages, files, remedy |
| post | any command that changed `node_modules` | UNKNOWN | 1 (2 `--strict`) | stdout and stderr |
| post | any command that changed `node_modules` | ALIVE | 0 | one line (Claude Code: `additionalContext`) |
| any | the guard itself fails | fail open | 1 (2 `--fail-closed`) | stderr |

A MONSTER blocks before a rewrite is considered; a rewrite that is printed carries the UNKNOWN warnings on stderr (exit 0 is needed for the structured decision).

**Why "ask", not "allow", for Kiro.** Kiro documents `allow` as skipping the permission prompt the call would otherwise show. A hook that adds `--ignore-scripts` should not also approve an `npm install <anything>` the user would have been asked about, so the guard answers `ask` (the prompt is kept) and only `--allow-rewrite` sends `allow`. Claude Code applies `updatedInput` without a decision and evaluates its permission rules against the new input, so the guard sends none there.

**Why fail open.** A hook that exits 2 on its own bug blocks every shell command the agent tries, with no way out but editing the hook. The guard is a convenience in front of the real gate (CI with `npm ci --ignore-scripts`), so an internal failure is a visible warning (exit 1). `--fail-closed` is there for setups that prefer the opposite. The entry point sets the same code for a run that dies before deciding (uncaught exception, lost promise, a stdout write error).

**Verification.** `verify(root)` runs `checkLauncher` (a guard that lives in the tree it verifies is reported as UNKNOWN), reads the speed cache, then `scanProject`: `scan({offline: true})`, then, for the patients whose reanimation failed with `OFFLINE_CACHE_MISS` or `NO_INTEGRITY` and unless `--offline`, `scan({offline: false, only: names})`; those patients are replaced by id, and verdict and summary recomputed (`verdict.ts`). `LedgerError` and `GateError` become UNKNOWN with the message; anything else is an internal error (fail open).

**Speed cache.** `fingerprint(root)` hashes what Requirement 6.1 lists: one `lstat` per entry and one `readdir` per folder, about 0.15 s for the 30,000 entries of an 818-package tree, against seconds for a scan. A first design keyed only the top level (each package folder and its `package.json`); it let an appended line in `index.js` ride on a cached ALIVE for ten minutes, since appending to a file moves neither its folder's times nor its `package.json`. The full walk closes that: a write moves the file's ctime, which no unprivileged process can set back. Folder times are left out (a folder is described by its listing), so a tool writing `node_modules/.cache` does not invalidate the key. It is taken before the scan and again after; a record is written only when both match and the scan was ALIVE with no UNKNOWN. The folder and file must be real, owned by the user and closed to group and others (POSIX), so another local user cannot plant an ALIVE verdict in a shared temp directory.

## Runtime shims (Requirement 8)

**Why shims.** The guard reads the command line. `make test`, `./run.sh`, `bash scripts/x.sh` and a husky hook reach node through files it never reads. Rather than read every Makefile and script (unbounded), Autopsy stands at the other end: every route to project code passes through `node` (or npm, npx, yarn, pnpm, bun, corepack, which start it), and a `#!/usr/bin/env node` script resolves `node` on PATH. A folder of wrappers first on PATH meets all of them.

**The wrapper** is POSIX `sh` (dash, bash, busybox: no bashisms), because it runs on every `node` start and must cost nothing outside a project. In order:
1. Loop guard: `AUTOPSY_SHIM_CHAIN="$$:<hops>"`. A shim that `exec`s another shim keeps its pid (and so does `exec env node` from a shebang), so the count grows only along a chain of execs and resets in every forked child; past 8 it stops (127). A shim baked with a folder it does not live in would otherwise exec itself forever.
2. The real tool: PATH entries after the shim's folder (all of PATH when the folder is not on it), skipping the folder and any entry whose `<tool>` is the same file (`-ef`: a symlinked alias of the folder). `set -f` and `IFS=:` around the split, so an entry is never globbed.
3. `AUTOPSY_SHIM_BYPASS=1`: exec at once.
4. The project, found in sh (builtins only, plus one `cd … && pwd` subshell for a relative script path): from the script's folder for `node <file>`, else `$PWD`, up to the first `package-lock.json`/`npm-shrinkwrap.json` (file or link, as `findLockfile`), stopping at another manager's lockfile (as `locateProject`). No project, no `node_modules`, or `AUTOPSY_SHIM_VERIFIED` equal to it: exec at once. Logical paths throughout (`$PWD`, `pwd` without `-P`), so the root the shell finds is the string `path.resolve` gives the check. npm, yarn and pnpm arguments that move the tool elsewhere (`--prefix`, `-C`, `--cwd`, `--dir`) always go to the check.
5. The check, `"$node" "$cli" shim check --cwd "$PWD" --tool <tool> -- "$@"`, both absolute and baked at install (`process.execPath` and this package's `dist/cli.js`): a node looked up on PATH could be the tampered `node_modules/.bin/node` the check is about to judge. `NODE_OPTIONS=` and `NODE_PATH=` are emptied for it (a Makefile can export `NODE_OPTIONS=--require ./node_modules/x/evil.js`), and `AUTOPSY_SHIM_BYPASS=1` keeps it from ever meeting a shim.
6. Exit 0: export `AUTOPSY_SHIM_VERIFIED` (when printed) and `exec` the tool. Exit 2: exit **126**. Else: warn and exec (or 126 under `AUTOPSY_SHIM_FAIL_CLOSED=1`). 126 is POSIX's "found but cannot be executed": distinct from a failing test (1), a usage error or the guard's block (2) and a missing command (127); `make` reports `Error 126`, git aborts the commit.

**Once per command tree.** `npm test` checks once; the `sh -c 'node …'` npm starts, the workers a test runner forks and the `npx` a script calls see `AUTOPSY_SHIM_VERIFIED=<root>` and exec at once (about 2 ms). A child in another project (its root differs) is checked. Installs are never marked: `npm install` through the shim runs unchecked (the guard rewrote it and verifies it after), and each install script npm then runs meets the `node` shim with no mark, so it is checked against the tree as it stands at that moment; a MONSTER fails that script, and with it the install. Mid-install, the tree is ahead of the lockfile (npm writes it last): a fresh `file:` link is an unrecorded `PACKAGE_DIR_SYMLINK`, a new folder a stray. The manual run showed a clean `npm install ./localpkg` with a postinstall refused for exactly that. So when `$npm_command` is an install command and `$npm_lifecycle_event` an install lifecycle event, bodies condemned by graph-drift alone do not block (a note says so, and nothing is marked verified); a changed file, an added install script or a bad signature still does, and the guard's PostToolUse verifies the finished tree.

**The check** is the guard's `verify` with one change: the launcher's PATH is not consulted (`checkLauncher` refuses a PATH holding `<root>/node_modules/.bin/node`, which would turn a planted `.bin/node` into an UNKNOWN warning and let it run; with the check on an absolute node, the scan judges it instead: `BIN_LINK_HIJACKED`). The arguments are read with `classifyCommand(<tool> <args>)`, so `npm -v`, `npm i -g x`, `npm view`, `corepack enable` and `npx` without `node_modules` cost no scan.

**The folder** must be the user's alone: a shim is code that runs on every `node`. A symlink, another owner, group or other write, or a parent others can rename it in are refused. Shims are written atomically (temp file and rename); a file that is not ours is never overwritten. Only tools found on PATH get a shim, so `command -v yarn || npm …` keeps its answer.

**Cost.** Outside a project, or with the mark: a sh start and a few `test`s, about 2 ms over node's own start. In a project, first `node` of a tree with a warm speed cache: node's start, the CLI's imports, `fingerprint` and the cache read: 0.22 s measured on zoo/big (818 packages, 29,623 entries; 0.32 s before the fingerprint hashed its numbers as raw doubles instead of printing them).

### Getting the folder on the agent's PATH

**Claude Code: `CLAUDE_ENV_FILE`.** The hooks reference (code.claude.com/docs/en/hooks, "Persist environment variables"): "SessionStart hooks have access to the `CLAUDE_ENV_FILE` environment variable, which provides a file path where you can persist environment variables for the shell commands Claude runs later in the session." and "Each Bash command runs the file's contents as shell code before the command itself". `autopsy shim session-start` installs the shims and appends the PATH line once (a resumed session runs SessionStart again). The line reads `$PATH`, so PowerShell commands receive none of the file's variables (the reference: a line such as `export PATH="$PATH:./node_modules/.bin"` means "PowerShell commands receive none of the variables"); the shims are for POSIX shells anyway.

**Kiro CLI V3: a command prefix.** No Kiro page documents a way to set the agent shell's environment: an agent configuration's `env` is per MCP server ("`env` (optional): Environment variables to set for the server"), and a SessionStart hook's stdout "is added to agent's context". So the PreToolUse guard rewrites each shell command (`--shim`) through `updatedInput`, documented for Kiro CLI 3.4+: "`permissionDecision` is `allow`, `ask`, or `deny`. `allow` skips the permission prompt this one call would otherwise show, `ask` keeps the prompt", and "A **Run Command** Hook can return `hookSpecificOutput.updatedInput` to replace the tool's complete input object. … Kiro validates the replacement and keeps the normal permission checks. If Kiro asks you to approve the tool call, it shows the final arguments." `ask` therefore adds no prompt of its own. Yet live (Kiro CLI 3.8.0) every rewritten command showed "Confirm execute_bash" where the user had trusted shell commands, so a command that `readsOnly()` (shell.ts: every segment and substitution on a short allow-list, Requirement 8.9) gets no prefix and no structured output at all: those cannot start node by any route. The list is deliberately short: `awk` (its `system()`), `sed` other than `-n Np` (`e`, `w`), `find -exec`, `rg --pre`, `git -c` and external diff drivers, assignments (`GIT_EXTERNAL_DIFF=…`) and anything unknown keep the prefix. The prefix is one `export` statement (one sub-command: "Compound commands (using `;`, `&&`, `||`, `|`) are split and each sub-command is evaluated independently"), placed before the whole command so it covers every segment, `cd` and subshell. Two documented interactions remain: a rule that approves `npm *` does not approve the `export PATH=…` sub-command, and "`ask` wins over `allow`" when another hook allows the call. The live check (task 17) is to confirm the rewrite under `--trust-all-tools`.

**The PATH line** is `export PATH="<dir>:${PATH#<dir>:}"`: it strips the copy it put at the front before, so a persistent shell or a resumed session keeps the folder once, first. Only folders made of `[A-Za-z0-9_@%+=,./~ -]` are carried (no quote, `$`, backtick, backslash, glob character or colon can reach the double quotes or the `#` pattern); the default `~/.autopsy/shims` qualifies for any ordinary home.

## Re-verifying after any command (Requirement 9)

Installs were the only commands verified after they ran; a `./setup.sh` that appends to `node_modules/x/index.js` went unseen until code ran. Now every PostToolUse fingerprints the projects the command worked in (`readCommand().dirs`: the start, `cd`/`pushd`/`env -C`, `--prefix`/`--cwd`/`-C`, the steps).

**Attribution.** PreToolUse takes the fingerprint just before the command and writes it to `pre-<sha256(session, tool_use_id, command, root)>.json` in the private folder (under the rewritten command too, which is what the PostToolUse carries). PostToolUse reads and removes it: equal means the command changed nothing (silent), different means it did (``changed during `<cmd>` ``). A pre and a post that do not pair up (no PreToolUse hook, a host that sends neither id) fall back to the last fingerprint any scan judged (`seen-<sha256(root)>.json`, every verdict) or the last ALIVE key: equal is silent, different is ``changed since Autopsy last verified it (during `<cmd>` or before it)``, and none at all means the project is verified once, silently when ALIVE. Records nobody collected (a blocked call) go after an hour.

**Getting a MONSTER to a Kiro agent (Requirement 9.6).** Live, Kiro CLI 3.8.0 showed the PostToolUse report after `./setup.sh` to the user only; a PreToolUse exit 2 with stderr does reach the agent. So the post check leaves `notice-<sha256(session)>-<sha256(root)>.json` (the report and the fingerprint it judged), and `decidePre` first takes this session's notices: still that fingerprint, the command is held once (exit 2, the report, and that the command was not run and the agent should reply to the user, then continue); changed, dropped. Taking removes the file, so the next command runs as usual (code from the tree is still blocked by the guard and the shims). One fingerprint per notice, only while one exists. Claude Code delivers PostToolUse stderr to the model, so no notice is left for it: holding a command there would only repeat the report.

**Cost.** One more fingerprint per hook: about 0.1 s for 30,000 entries (each hook about 0.2 s in all on zoo/big, 0.1 s with `--watch-limit 0`). The walk stops at `--watch-limit` entries (default 100,000) and the project is skipped silently. The fingerprint hashes the numbers of each `lstat` as raw doubles and the paths once at the end: printing a float per entry cost more than the `lstat` itself.

## Correctness properties
- **Property 1: The reader never throws.** *For any* string and either flavour, `classifyCommand` returns. **Validates: Requirements 2.7, 1.4**
- **Property 2: No trigger, no step.** *For any* command that names no package manager, node, `node_modules` or known runner, `classifyCommand` returns no step (the command is "other"). **Validates: Requirements 2.3c, 2.4**
- **Property 3: A rewrite only inserts `--ignore-scripts`.** *For any* command built from npm installs and other commands, `rewriteInstalls` inserts exactly one ` --ignore-scripts` per npm install that lacked it, every npm install in the result skips scripts, and the steps (kind, manager, directory) are unchanged. **Validates: Requirement 4.1**
- **Property 4: The hook contract.** *For any* stdin, `runGuard` resolves to 0, 1 or 2, and to 1 (or 2 under `--fail-closed`) whenever it does not allow. **Validates: Requirements 1.4, 3, 4**
- **Property 5: Baked values survive the shell.** *For any* tool and any absolute folder, node and CLI path (quotes, `$`, backticks, spaces), the shim's assignments, run by `/bin/sh`, give back exactly those strings. **Validates: Requirement 8.2**
- **Property 6: The PATH prefix is idempotent and invisible.** *For any* command and plain folder, `withShimPath` applied twice equals applied once, and the command reader finds the same steps (kind, manager, directory, `--ignore-scripts`, rewrite offset shifted by the prefix) with and without it. **Validates: Requirements 8.7, 8.9, 8.10**
- **Property 8: Heredoc bodies are data.** *For any* command of npm installs, other commands and heredocs (any delimiter quoting, `<<-`, bodies of npm/node lines, quotes and parentheses), no step's `insertAt` falls in a body, `rewriteInstalls` and `withShimPath` leave every body byte for byte, and emptying every quoted body leaves the steps unchanged. **Validates: Requirements 2.8, 4.1, 8.9**
- **Property 7: A shim refuses only a MONSTER.** *For any* arguments, `autopsy shim check` resolves to 0 or 1 when no scan reports a MONSTER (here, every scan throws), never to 2. **Validates: Requirements 8.4, 8.5**

## Testing
- `test/shell.test.ts`: a table of real commands (compound commands, env prefixes, `--prefix`, `cd`, quoted arguments, substitutions, `sh -c`, Windows paths, PowerShell, harmless lookalikes), directories, rewrites.
- `test/guard.test.ts`: real fixture projects (lockfile, `node_modules`, a private npm cache built from real tarballs; a registry double for the online pass, no network): tampered `npm test` blocks with the evidence; clean allows; `ls` never scans; installs are rewritten with every field kept, or blocked for hosts that cannot take a rewrite; Claude Code events; PostToolUse; failing open and `--fail-closed`; cache hits, invalidation, `--max-age`, MONSTER never cached, corrupt and group-writable caches ignored.
- `test/guard.test.ts` (Requirements 8.5, 8.9, 9): `autopsy shim check` on fixture projects (clean prints the root, tampered blocks with the message, a planted `.bin/node` is `BIN_LINK_HIJACKED`, installs, version flags, global installs and folders without a project scan nothing, UNKNOWN warns or blocks under `AUTOPSY_SHIM_STRICT=1`, errors are 1); `--shim` (prefix, every field kept, `ask`, idempotent, with `--ignore-scripts`, MONSTER first, not for Claude Code, older Kiro or PowerShell, pairing with the PostToolUse, a folder in the way); the post-command check (unchanged silent, tampered blocks with attribution and once only, ALIVE note as `additionalContext`, unpaired fallback, first sight silent, `cd`, `--watch-limit`).
- `test/shim.test.ts` (Requirement 8): the generated scripts (`sh`/`dash`/`bash -n`, no bashisms, quoting), the PATH line in three shells, install/uninstall/status (0700, tools on PATH only, refusals), and the shims run for real by `/bin/sh` with fake tools and a stand-in check run by the real node: no project, the check's argv and environment, `AUTOPSY_SHIM_VERIFIED` inheritance across a fake npm's children, `--prefix`, a script's own project, 126, fail open and closed, bypass, aliases and the loop guard, 127, a Makefile, a script, a `#!/usr/bin/env node` bin and a git pre-commit hook; `session-start` against a `CLAUDE_ENV_FILE`; and, when `dist/` is built, the whole chain on a fixture project with a private npm cache.
- `test/shell.test.ts`: `readCommand` directories; assignments with expansions.
- `test/shell.test.ts` (`heredocs`, `readsOnly`): cat/tee/python bodies untouched, the line before and the commands after, `<<-`, several heredocs, unterminated, fed to a shell, `node <<EOF`, unquoted substitutions, heredocs inside `$(…)`, here-strings, arithmetic, double-quoted substitutions; the read-only allow-list and what it refuses.
- `test/guard.test.ts` (`guard --shim`, `a MONSTER report held for the next command`): read-only commands get no output, mixed ones and `find -exec` the prefix; the held report, once, per session, dropped when the tree changed, none for Claude Code.
- `test/properties/guard.prop.test.ts`: Properties 1–8.
