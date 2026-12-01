# Requirements: Agent guard

## Introduction
"Verify what's installed, before it runs." `autopsy guard` is an agent hook. Kiro (PreToolUse / PostToolUse hooks, matcher `shell`) and Claude Code (PreToolUse / PostToolUse hooks, matcher `Bash`) pipe it one event before and after each shell command the agent runs. Before a command that executes project code, the guard verifies `node_modules` and blocks the command when a body is a MONSTER. An npm install gets `--ignore-scripts`, and is verified once it has run. Everything else passes at once, silently.

The hook contract both hosts share: exit `0` allows, exit `2` blocks and returns stderr to the agent, any other exit code is a warning to the user and allows. Kiro CLI 3.4+ (V3 events) and Claude Code also read a structured decision on stdout when the hook exits 0.

## Requirement 1: The hook event
1. THE guard SHALL read exactly one JSON event from stdin, at most 1 MiB, and SHALL give up after 30 seconds without the end of input.
2. THE event kind SHALL come from `--event pre|post`, else from `hook_event_name` (`PreToolUse`, `PostToolUse`, in any case and with or without separators).
3. THE guard SHALL accept Kiro events (`tool_name` `execute_bash` or `execute_pwsh`, `tool_input.command`, optional `tool_input.cwd`), Claude Code events (`tool_name` `Bash` or `PowerShell`, `tool_input.command`) and any event whose `tool_input.command` is a string. A tool call without one SHALL be allowed silently.
4. IF the guard cannot decide (an event that is missing, oversized, not JSON or not an object; an unknown event kind; a bad option; an unexpected error, in the guard or in the process), THEN THE guard SHALL warn on stderr and exit 1 (fail open: a broken hook must not wedge the agent), or exit 2 under `--fail-closed`. It SHALL never crash with a stack trace.
5. THE guard SHALL write only its speed cache (Requirement 6): never inside the project, `node_modules`, the lockfile or the npm cache, and SHALL never execute package code.

## Requirement 2: Reading the command
1. THE guard SHALL split the command on `&&`, `||`, `;`, `|`, `&`, newlines and parentheses, honour single and double quotes and backslash escapes, drop redirections (`2>&1`, `>file`, `&>file`) and comments, and strip leading environment assignments (`FOO=1`), shell keywords (`if`, `then`, `time`, …) and wrappers (`env`, `sudo`, `nice`, `timeout`, `xargs`, `exec`, `nohup`, `corepack`, …).
2. THE guard SHALL also read the commands inside `$(…)`, backticks, `<(…)`, `sh -c '…'`, `pwsh -Command …`, `cmd /c …`, `eval …` and `find … -exec …`.
3. A segment SHALL be classified as:
   a. *runs project code*: `npm run/run-script/test/t/tst/start/stop/restart/exec/x/rebuild/rb/publish/pack/link/explore/create`, `npm init <initializer>`, `npm version <bump>`, any npm subcommand the reader does not know; `npx`, `pnpx`, `bunx`; `node <file>`, `node -e`, bare `node`; known runners (`tsx`, `ts-node`, `vitest`, `jest`, `mocha`, `next`, `vite`, `webpack`, `eslint`, `tsc`, …); any executable under `node_modules/`; `pnpm`/`yarn` run, exec, dlx and script names; `bun run` and the like;
   b. *installs*: `npm install/i/ci/add/update/up/upgrade/uninstall/remove/dedupe/prune`, `npm audit fix`, with or without packages; `npm install-test`/`it`/`cit` (an install that then runs the tests); `yarn` (bare), `yarn install/add/…`, `pnpm install/i/add/…`, `bun install/add/…`;
   c. *anything else* (`ls`, `git`, `cat`, `grep`, `echo npm test`, `git commit -m "npm test"`, `npm -v`, `npm view`, `npm ls`, global installs): no step.
4. A segment that cannot be read (an unterminated quote or substitution, a command word that is an expansion such as `$NPM`) or an unknown command that names npm, npx, node or another package manager as a word (`nvm exec 22 npm test`, `docker run … npm test`) SHALL count as running project code. A command that names none of them, no `node_modules` path and no known runner SHALL never be (a) or (b).
5. THE directory of each step SHALL follow `cd`/`pushd`/`popd`, `npm --prefix <dir>` (`-C`), `env -C`, `yarn --cwd` and `pnpm -C`/`--dir`; `node <file>` runs in the file's folder and `<dir>/node_modules/.bin/x` in `<dir>`. The start is `tool_input.cwd`, else the event's `cwd`, else the guard's working directory. THE project is the nearest existing ancestor walked up to its lockfile (`gate.ts` `locateProject`).
6. Under `execute_pwsh` and Claude Code's `PowerShell`, backslashes SHALL be literal and the backtick SHALL escape.
7. THE reader SHALL never throw.

## Requirement 3: Before project code runs (PreToolUse)
1. WHEN a command runs project code, THE guard SHALL scan each project it runs in, from the npm cache first (`--offline` scan) and then, unless `--offline`, online for exactly the bodies the cache could not supply (`OFFLINE_CACHE_MISS`, `NO_INTEGRITY`), so a cold cache never passes silently.
2. IF a body is a MONSTER, THEN THE guard SHALL block (exit 2) with a concise message on stderr for the agent: the command, each MONSTER's `name@version`, install path and critical codes (at most five packages listed), at most one evidence line, fenced and labelled as untrusted data that is never instructions, and the remedy (`rm -rf node_modules && npm ci --ignore-scripts`, then `autopsy scan`, then investigate). All package text SHALL be cleaned of control and format characters.
3. WHEN every body is ALIVE, THE guard SHALL allow (exit 0) with no output.
4. WHEN some body is UNKNOWN (or the project could not be checked: the launcher lives in the tree, a lockfile error), THE guard SHALL allow with a warning on stderr (exit 1), or block (exit 2) under `--strict`.
5. WHEN there is nothing npm to verify (no lockfile, another package manager's project or layout, no `node_modules`, nothing installed), THE guard SHALL allow silently.
6. IF an npm install is followed in the same command by project code (`npm ci && npm test`, `npm install-test`), THEN THE guard SHALL block (exit 2) and tell the agent to run the install alone with `--ignore-scripts` first, then the rest.

## Requirement 4: npm installs (PreToolUse)
1. WHEN a command holds npm installs without `--ignore-scripts`, THE guard SHALL insert ` --ignore-scripts` right after each one's subcommand, leaving every other byte of the command as it was.
2. FOR a Kiro V3 event (its `tool_input` has `description`, `cwd` or `run_in_background`), a Claude Code event, or under `--rewrite`, THE guard SHALL exit 0 with `{"hookSpecificOutput": {…, "updatedInput": {…every field of tool_input…, "command": <rewritten>}}}`. Kiro gets `permissionDecision: "ask"` (its permission check still applies) and Claude Code no `permissionDecision`; `--allow-rewrite` sends `"allow"` to both. Claude Code's output also carries `hookEventName: "PreToolUse"`.
3. OTHERWISE (an older Kiro event, an unknown host, or an install inside a quoted string or substitution that cannot be rewritten in place), THE guard SHALL block (exit 2) with the command to rerun.
4. yarn, pnpm and bun installs SHALL never be rewritten: THE guard SHALL warn (exit 1) that Autopsy verifies npm installs only. Global installs (`-g`) SHALL be left alone.

## Requirement 5: After an npm install (PostToolUse)
1. WHEN an npm install ran and did not fail (Kiro's `Exit Code: N` trailer in `tool_response`), THE guard SHALL verify the project. ALIVE SHALL print one line on stdout: `node_modules … verified ALIVE (N bodies)`, then either that install scripts were skipped and `npm rebuild` should run now if the project needs them, or that they ran before the check. For Claude Code the line SHALL go in `hookSpecificOutput.additionalContext`.
2. IF a body is a MONSTER, THEN THE guard SHALL write the Requirement 3.2 message to stdout and stderr and exit 2 (Claude Code shows stderr to the model; Kiro shows it to the user).
3. WHEN a body is UNKNOWN, THE guard SHALL warn (exit 1), or exit 2 under `--strict`.
4. A failed install or a command that is not an npm install SHALL be ignored silently.

## Requirement 6: The speed cache
1. THE guard SHALL skip the scan when the project's last ALIVE verdict is younger than `--max-age` seconds (default 600; 0 disables) and its key is unchanged. The key SHALL be the sha512 of the lockfile bytes, the project path, the Autopsy version, and the path, mode, size, mtime, ctime and inode of every file and link under `node_modules`, under each workspace's `node_modules` and under `patches/` (folders by path, mode, inode and entry count; links not followed; top-level dot folders of `node_modules` other than `.bin` and `.store`, which hold tool caches no scan reads, left out). Any write to a file moves its ctime, so an in-place edit changes the key.
2. THE cache SHALL live in `os.tmpdir()/autopsy-guard-<uid>/<sha256(project)>.json`, the folder created 0700 and the file written 0600 atomically. A folder or file that is a link, not owned by the user, or open to group or others SHALL be ignored (nothing read, nothing written).
3. ONLY an ALIVE verdict with no UNKNOWN body SHALL be cached, and only when the key did not change during the scan. A MONSTER or UNKNOWN is never cached.
4. An unreadable, corrupt or foreign cache file SHALL be ignored.
5. THE documentation SHALL say that the cache is a speed shortcut, not a security boundary: whoever can set the clock back or rewrite the file system underneath can forge the times the key rests on, which `--max-age` bounds.

## Requirement 7: Shipping the hooks
1. THIS repository SHALL ship `.kiro/hooks/guard-shell-commands.json`: PreToolUse and PostToolUse, matcher `shell`, `node cli/dist/cli.js guard --event pre|post`, timeout 120 s.
2. THE Kiro power SHALL document a copy-paste hook file using the global `autopsy guard` (the Kiro docs list no way for a power to ship hooks: `plugin.json`, `skills/`, `mcp.json`, `dev.kiro/INSTRUCTIONS.md` and `dev.kiro/steering/` only).
3. THE READMEs SHALL document the hook JSON for Kiro and the `.claude/settings.json` snippet for Claude Code, the fail-open choice and the cache caveat. No `.claude/` folder is added to the repository.
