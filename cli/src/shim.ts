import { randomBytes } from 'node:crypto';
import { accessSync, appendFileSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { VERSION } from './version.js';

/**
 * Runtime shims (.kiro/specs/agent-guard, Requirement 8): a private folder of
 * POSIX sh wrappers named node, npm, npx, yarn, pnpm, corepack, bun, … put
 * first on the agent shell's PATH. The guard reads command lines; a shim
 * catches what a command line hides (`make test`, `./run.sh`, a git hook, a
 * `#!/usr/bin/env node` script): before the real tool runs, it asks
 * `autopsy shim check`, run by an absolute node on Autopsy's own dist/cli.js
 * (never through a shim, never project code), and refuses a MONSTER.
 *
 * This module writes, removes and describes the shims, and puts their
 * folder on PATH for Claude Code (CLAUDE_ENV_FILE) and Kiro (a command
 * prefix). The check itself is guard.ts `runShimCheck`.
 */

/** Every tool a shim may stand in for; a shim is written only for a tool found on PATH, so `command -v yarn` keeps its answer. */
export const SHIM_TOOLS = ['node', 'nodejs', 'npm', 'npx', 'yarn', 'yarnpkg', 'pnpm', 'pnpx', 'corepack', 'bun', 'bunx'] as const;
export type ShimTool = (typeof SHIM_TOOLS)[number];
/** The exit code of a shim that refused to run a tool from a MONSTER node_modules ("found, but cannot be executed"). */
export const SHIM_EXIT_BLOCK = 126;
/** The second line of every shim: how uninstall and install tell ours from anything else. */
export const SHIM_MARK = '# autopsy-shim 1';
const MANIFEST = '.autopsy-shims.json';

export class ShimError extends Error {
  override name = 'ShimError';
}

export function defaultShimDir(home: string = os.homedir()): string {
  return path.join(home, '.autopsy', 'shims');
}

/** This package's own CLI, which the shims run their check with (dist/cli.js next to this file). */
export function cliPath(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli.js');
}

/** A word quoted for a POSIX shell when it needs it. */
export function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : shQuote(word);
}

/** Always single-quoted: safe for any bytes but NUL. */
export function shQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** Characters a PATH line can carry unquoted inside double quotes and in a ${PATH#…} pattern (no $, `, \, ", ', glob characters or colon). */
const PLAIN_DIR = /^\/[\w@%+=,./~ -]*$/;

/**
 * The shell line that puts `dir` first on PATH, once: run again (a resumed
 * session, a persistent shell), it strips the copy it put there before.
 * Undefined for a folder whose name the line cannot carry safely.
 */
export function shimPathLine(dir: string): string | undefined {
  const clean = dir.length > 1 ? dir.replace(/\/+$/, '') : dir;
  if (!PLAIN_DIR.test(clean)) return undefined;
  return `export PATH="${clean}:\${PATH#${clean}:}"`;
}

/** True for fish, which has no ${PATH#…} and needs its own PATH line. */
export function isFishShell(shell: string | undefined): boolean {
  return shell !== undefined && /(^|\/)fish$/.test(shell);
}

/** The fish line that puts `dir` first on PATH, once. Undefined for a folder whose name the line cannot carry. */
function fishPathLine(dir: string): string | undefined {
  const clean = dir.length > 1 ? dir.replace(/\/+$/, '') : dir;
  if (!PLAIN_DIR.test(clean)) return undefined;
  return `set -gx PATH '${clean}' (string match -v -- '${clean}' $PATH)`;
}

/** The command run with the shims first on PATH (Kiro, `autopsy guard --shim`). Idempotent; undefined when the folder cannot be carried. `shell` is the user's $SHELL: fish gets its own prefix. */
export function withShimPath(command: string, dir: string, shell?: string): string | undefined {
  const line = isFishShell(shell) ? fishPathLine(dir) : shimPathLine(dir);
  if (line === undefined) return undefined;
  const prefix = `${line}; `;
  return command.startsWith(prefix) ? command : `${prefix}${command}`;
}

/** The command without a leading shim PATH line that withShimPath added (for naming the command in reports). */
export function withoutShimPath(command: string): string {
  const m = /^export PATH="(\/[\w@%+=,./~ -]*):\$\{PATH#([^}]*)\}"; /.exec(command);
  if (m && m[2] === `${m[1]}:`) return command.slice(m[0].length);
  const f = /^set -gx PATH '(\/[\w@%+=,./~ -]*)' \(string match -v -- '([^']*)' \$PATH\); /.exec(command);
  return f && f[2] === f[1] ? command.slice(f[0].length) : command;
}

export interface ShimSpec {
  tool: string;
  /** The shims' folder (absolute). */
  dir: string;
  /** The node the check runs with (absolute; never looked up on PATH). */
  node: string;
  /** Autopsy's dist/cli.js (absolute). */
  cli: string;
}

/**
 * The shim for one tool: POSIX sh, every baked value single-quoted. It
 * finds the real tool (the next match on PATH after its own folder), and runs
 * it at once when AUTOPSY_SHIM_BYPASS=1, when there is no npm project
 * (lockfile and node_modules) above the directory it works in, or when
 * AUTOPSY_SHIM_VERIFIED already names that project (an outer shim checked it:
 * once per command tree, not once per node a test runner spawns). Otherwise it
 * asks `autopsy shim check`: 0 runs the tool with AUTOPSY_SHIM_VERIFIED set, 2
 * (MONSTER) exits 126 without running it, anything else fails open with a
 * warning (or closed under AUTOPSY_SHIM_FAIL_CLOSED=1).
 */
export function shimScript(spec: ShimSpec): string {
  return `#!/bin/sh
${SHIM_MARK} (${spec.tool}): written by \`autopsy shim install\`, removed by \`autopsy shim uninstall\`. Do not edit.
# Before ${spec.tool} runs, Autopsy verifies the npm project's node_modules, and a MONSTER is never run.
autopsy_tool=${shQuote(spec.tool)}
autopsy_dir=${shQuote(spec.dir)}
autopsy_node=${shQuote(spec.node)}
autopsy_cli=${shQuote(spec.cli)}

# A shim that reaches another shim by exec, with no fork between, keeps its pid: count those hops to stop a loop.
case \${AUTOPSY_SHIM_CHAIN-} in
  "$$":*) autopsy_hops=\${AUTOPSY_SHIM_CHAIN#*:} ;;
  *) autopsy_hops=0 ;;
esac
case $autopsy_hops in ''|*[!0-9]*) autopsy_hops=0 ;; esac
if [ "$autopsy_hops" -ge 8 ]; then
  printf '%s\\n' "autopsy shim: $autopsy_tool keeps resolving to an Autopsy shim (a loop on PATH); not running it" >&2
  exit 127
fi
AUTOPSY_SHIM_CHAIN="$$:$((autopsy_hops + 1))"
export AUTOPSY_SHIM_CHAIN

# The real tool: the next match on PATH after this folder (anywhere on PATH when the folder is not on it).
autopsy_real=
autopsy_after=1
case ":$PATH:" in *":$autopsy_dir:"*|*":$autopsy_dir/:"*) autopsy_after=0 ;; esac
set -f
IFS=:
for autopsy_entry in $PATH; do
  if [ "$autopsy_entry" = "$autopsy_dir" ] || [ "$autopsy_entry" = "$autopsy_dir/" ]; then
    autopsy_after=1
    continue
  fi
  [ "$autopsy_after" = 1 ] || continue
  [ -n "$autopsy_entry" ] || autopsy_entry=.
  autopsy_try=$autopsy_entry/$autopsy_tool
  if [ -f "$autopsy_try" ] && [ -x "$autopsy_try" ] && ! [ "$autopsy_try" -ef "$autopsy_dir/$autopsy_tool" ]; then
    autopsy_real=$autopsy_try
    break
  fi
done
unset IFS
set +f
if [ -z "$autopsy_real" ]; then
  printf '%s\\n' "$autopsy_tool: not found (autopsy shim: no $autopsy_tool on PATH after $autopsy_dir)" >&2
  exit 127
fi
if [ "\${AUTOPSY_SHIM_BYPASS-}" = 1 ]; then
  exec "$autopsy_real" "$@"
fi

# Where the tool works: the script node runs, else here. Options that move npm, yarn or pnpm elsewhere always go to the check.
autopsy_from=$PWD
autopsy_moved=0
case $autopsy_tool in
  node|nodejs)
    case \${1-} in
      -*|'') ;;
      */*)
        if [ -f "$1" ]; then
          autopsy_up=\${1%/*}
          case $autopsy_up in
            '') autopsy_from=/ ;;
            /*)
              case $autopsy_up/ in
                */./*|*/../*|*//*) autopsy_from=$(cd -- "$autopsy_up" 2>/dev/null && pwd) ;;
                *) autopsy_from=$autopsy_up ;;
              esac ;;
            *) autopsy_from=$(cd -- "./$autopsy_up" 2>/dev/null && pwd) ;;
          esac
        fi ;;
    esac ;;
  *)
    for autopsy_arg in "$@"; do
      case $autopsy_arg in
        --prefix|--prefix=*|-C|-C*|--cwd|--cwd=*|--dir|--dir=*) autopsy_moved=1 ;;
      esac
    done ;;
esac
[ -n "$autopsy_from" ] || autopsy_from=$PWD

# The project: the nearest folder above with package-lock.json or npm-shrinkwrap.json (another manager's lockfile ends the walk).
autopsy_root=
autopsy_at=$autopsy_from
while :; do
  if [ -e "$autopsy_at/package-lock.json" ] || [ -h "$autopsy_at/package-lock.json" ] || [ -e "$autopsy_at/npm-shrinkwrap.json" ] || [ -h "$autopsy_at/npm-shrinkwrap.json" ]; then
    autopsy_root=$autopsy_at
    break
  fi
  if [ -e "$autopsy_at/yarn.lock" ] || [ -e "$autopsy_at/pnpm-lock.yaml" ] || [ -e "$autopsy_at/bun.lock" ] || [ -e "$autopsy_at/bun.lockb" ] || [ -e "$autopsy_at/.pnp.cjs" ] || [ -e "$autopsy_at/.pnp.js" ]; then
    break
  fi
  case $autopsy_at in /|'') break ;; esac
  autopsy_at=\${autopsy_at%/*}
  [ -n "$autopsy_at" ] || autopsy_at=/
done
if [ "$autopsy_moved" = 0 ]; then
  if [ -z "$autopsy_root" ] || ! [ -d "$autopsy_root/node_modules" ]; then
    exec "$autopsy_real" "$@"
  fi
  if [ "\${AUTOPSY_SHIM_VERIFIED-}" = "$autopsy_root" ]; then
    exec "$autopsy_real" "$@"
  fi
fi

# The check: Autopsy's own CLI on an absolute node, with nothing preloaded, never through a shim.
autopsy_verified=$(AUTOPSY_SHIM_BYPASS=1 NODE_OPTIONS= NODE_PATH= "$autopsy_node" "$autopsy_cli" shim check --cwd "$PWD" --tool "$autopsy_tool" -- "$@")
autopsy_code=$?
case $autopsy_code in
  0)
    if [ -n "$autopsy_verified" ]; then
      AUTOPSY_SHIM_VERIFIED=$autopsy_verified
      export AUTOPSY_SHIM_VERIFIED
    fi
    exec "$autopsy_real" "$@" ;;
  2)
    exit ${SHIM_EXIT_BLOCK} ;;
esac
if [ "\${AUTOPSY_SHIM_FAIL_CLOSED-}" = 1 ]; then
  printf '%s\\n' "autopsy shim: could not verify node_modules before $autopsy_tool (the check exited $autopsy_code); not running it (AUTOPSY_SHIM_FAIL_CLOSED=1)" >&2
  exit ${SHIM_EXIT_BLOCK}
fi
printf '%s\\n' "autopsy shim: could not verify node_modules before $autopsy_tool (the check exited $autopsy_code); running it anyway (the shim fails open; AUTOPSY_SHIM_FAIL_CLOSED=1 refuses instead)" >&2
exec "$autopsy_real" "$@"
`;
}

// ───────────────────────────── the folder ─────────────────────────────

function uid(): number | undefined {
  return process.getuid?.();
}

/** A folder only this user can change: a real directory (not a link), owned by the user, not writable by group or others. */
function checkPrivateDir(dir: string): void {
  let st;
  try {
    st = lstatSync(dir);
  } catch (error) {
    throw new ShimError(`cannot read ${dir}: ${(error as Error).message}`);
  }
  if (st.isSymbolicLink()) throw new ShimError(`${dir} is a symbolic link; the shims need a real folder that only you can change`);
  if (!st.isDirectory()) throw new ShimError(`${dir} is not a folder`);
  const me = uid();
  if (me !== undefined && st.uid !== me) throw new ShimError(`${dir} belongs to another user (uid ${st.uid}); the shims need a folder only you can change`);
  if ((st.mode & 0o022) !== 0) throw new ShimError(`${dir} is writable by group or others (mode ${(st.mode & 0o777).toString(8)}); run chmod 700 on it, or pass another --dir`);
}

/** The parent must not let anyone else swap the folder: owned by the user or root, and not open to others unless sticky (/tmp). */
function checkParent(dir: string): void {
  const st = statSync(dir);
  const me = uid();
  if (me !== undefined && st.uid !== me && st.uid !== 0) throw new ShimError(`${dir} belongs to another user (uid ${st.uid}), who could replace the shims' folder`);
  if ((st.mode & 0o022) !== 0 && (st.mode & 0o1000) === 0) throw new ShimError(`${dir} is writable by group or others without the sticky bit, so anyone could replace the shims' folder`);
}

function validDir(dir: string): string {
  if (!path.isAbsolute(dir)) throw new ShimError(`the shims' folder must be an absolute path, got "${dir}"`);
  if (/[:\n\r\0]/.test(dir)) throw new ShimError(`the shims' folder cannot be on PATH: its name holds a colon or a line break ("${dir.replace(/[\n\r\0]/g, '?')}")`);
  return path.resolve(dir);
}

/** Creates the folder 0700 when missing (its missing parents too), then checks it. */
function prepareDir(dir: string): void {
  mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  checkParent(path.dirname(dir));
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new ShimError(`cannot create ${dir}: ${(error as Error).message}`);
  }
  checkPrivateDir(dir);
}

function sameDir(a: string, b: string): boolean {
  if (path.resolve(a) === path.resolve(b)) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The tool as PATH finds it, the shims' own folder left out. */
export function findReal(tool: string, pathEnv: string, skip: string): string | undefined {
  for (const entry of pathEnv.split(path.delimiter)) {
    if (entry === '' || !path.isAbsolute(entry) || sameDir(entry, skip)) continue;
    const file = path.join(entry, tool);
    if (executable(file)) return file;
  }
  return undefined;
}

/** Whether a file is one of our shims (its second line is the mark). */
function isShim(file: string): boolean {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > 64 * 1024) return false;
    return (readFileSync(file, 'utf8').split('\n')[1] ?? '').startsWith(SHIM_MARK);
  } catch {
    return false;
  }
}

function exists(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/** Atomic: a shell never runs half a shim. */
function writeFileAtomic(file: string, text: string, mode: number): void {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(temp, text, { mode, flag: 'wx' });
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export interface ShimInstall {
  /** The shims' folder (absolute). */
  dir: string;
  /** The absolute node and the Autopsy CLI the check runs with. */
  node: string;
  cli: string;
  /** The PATH the real tools are looked up on (which shims to write). */
  pathEnv: string;
}

export interface ShimInstallResult {
  dir: string;
  tools: string[];
  /** Shims written (new or changed) and removed (their tool is gone from PATH). */
  written: string[];
  removed: string[];
}

interface Manifest {
  tool: 'autopsy-shims';
  version: string;
  node: string;
  cli: string;
  tools: string[];
}

/**
 * Writes the shims (idempotent: an unchanged shim is not rewritten) for
 * every tool found on PATH, removes ours for tools no longer there, and
 * records what it wrote. Never overwrites a file that is not one of our shims.
 * Throws ShimError.
 */
export function ensureShims(opts: ShimInstall): ShimInstallResult {
  const dir = validDir(opts.dir);
  if (!path.isAbsolute(opts.node) || !path.isAbsolute(opts.cli)) throw new ShimError('the shims need an absolute node and an absolute path to Autopsy');
  prepareDir(dir);
  const tools = SHIM_TOOLS.filter((tool) => tool === 'node' || findReal(tool, opts.pathEnv, dir) !== undefined);
  const result: ShimInstallResult = { dir, tools: [...tools], written: [], removed: [] };
  for (const tool of tools) {
    const file = path.join(dir, tool);
    const text = shimScript({ tool, dir, node: opts.node, cli: opts.cli });
    if (exists(file)) {
      if (!isShim(file)) throw new ShimError(`${file} exists and is not an Autopsy shim; not overwriting it (pass another --dir)`);
      try {
        const st = statSync(file);
        if (readFileSync(file, 'utf8') === text && (st.mode & 0o777) === 0o755) continue;
      } catch {
        // Rewritten below.
      }
    }
    writeFileAtomic(file, text, 0o755);
    result.written.push(tool);
  }
  for (const tool of SHIM_TOOLS) {
    if ((tools as readonly string[]).includes(tool)) continue;
    const file = path.join(dir, tool);
    if (isShim(file)) {
      unlinkSync(file);
      result.removed.push(tool);
    }
  }
  const manifest: Manifest = { tool: 'autopsy-shims', version: VERSION, node: opts.node, cli: opts.cli, tools: [...tools] };
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  let old = '';
  try {
    old = readFileSync(path.join(dir, MANIFEST), 'utf8');
  } catch {
    // First install.
  }
  if (old !== text) writeFileAtomic(path.join(dir, MANIFEST), text, 0o600);
  return result;
}

/** Removes our shims and the manifest (nothing else), then the folder if that left it empty. */
export function removeShims(dirInput: string): string[] {
  const dir = validDir(dirInput);
  if (!exists(dir)) return [];
  checkPrivateDir(dir);
  const removed: string[] = [];
  for (const tool of SHIM_TOOLS) {
    const file = path.join(dir, tool);
    if (isShim(file)) {
      unlinkSync(file);
      removed.push(tool);
    }
  }
  rmSync(path.join(dir, MANIFEST), { force: true });
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    // Left in place.
  }
  return removed;
}

export interface ShimState {
  dir: string;
  installed: string[];
  manifest?: Manifest;
  /** Where the folder stands on PATH: first, later (after the given entry), or absent. */
  onPath: { at: 'first' } | { at: 'later'; after: string } | { at: 'absent' };
  problems: string[];
}

export function shimState(dirInput: string, pathEnv: string): ShimState {
  const dir = validDir(dirInput);
  const installed = SHIM_TOOLS.filter((tool) => isShim(path.join(dir, tool)));
  const problems: string[] = [];
  let manifest: Manifest | undefined;
  try {
    manifest = JSON.parse(readFileSync(path.join(dir, MANIFEST), 'utf8')) as Manifest;
  } catch {
    // Not installed, or hand-made.
  }
  if (exists(dir)) {
    try {
      checkPrivateDir(dir);
    } catch (error) {
      problems.push((error as Error).message);
    }
  }
  if (installed.length === 0) problems.push('no shims installed');
  if (manifest !== undefined) {
    if (!executable(manifest.node)) problems.push(`the node the check runs with is gone: ${manifest.node} (run autopsy shim install again)`);
    if (!exists(manifest.cli)) problems.push(`the Autopsy CLI the check runs is gone: ${manifest.cli} (run autopsy shim install again)`);
  }
  const entries = pathEnv.split(path.delimiter);
  const index = entries.findIndex((e) => e !== '' && path.isAbsolute(e) && sameDir(e, dir));
  const onPath: ShimState['onPath'] = index < 0 ? { at: 'absent' } : index === 0 ? { at: 'first' } : { at: 'later', after: entries[index - 1] ?? '' };
  return { dir, installed, ...(manifest ? { manifest } : {}), onPath, problems };
}

// ───────────────────────────── `autopsy shim …` ─────────────────────────────

export const SHIM_USAGE = `Usage: autopsy shim install [--dir <dir>] [--print-path]
       autopsy shim uninstall [--dir <dir>]
       autopsy shim status [--dir <dir>]
       autopsy shim session-start [--dir <dir>]      (a Claude Code SessionStart hook)
       autopsy shim check --cwd <dir> --tool <name> -- <args…>   (what a shim runs)

Runtime shims: wrappers named node, npm, npx, yarn, pnpm, corepack, bun, …
(each tool found on PATH) in a private folder, default ~/.autopsy/shims
(mode 0700). With the folder first on PATH, every node or npm a script,
Makefile or git hook starts is checked first: in an npm project, Autopsy
verifies node_modules (the guard's speed cache, the npm cache, then the
registry for what it lacks) and a MONSTER is refused (exit ${SHIM_EXIT_BLOCK}). Once per
command tree: AUTOPSY_SHIM_VERIFIED carries the verified project to every
child. AUTOPSY_SHIM_BYPASS=1 runs the real tool unchecked; a failed check
runs it anyway with a warning, unless AUTOPSY_SHIM_FAIL_CLOSED=1.

  install        write the shims (idempotent); --print-path prints only the
                 shell line that puts the folder first on PATH
  uninstall      remove the shims (only files Autopsy wrote)
  status         where the shims are, what they wrap, where the folder is on PATH
  session-start  install, then append the PATH line to $CLAUDE_ENV_FILE
                 (Claude Code runs that file before each Bash command)

A shim is defence in depth, not a sandbox: a binary called by its absolute
path (/usr/bin/node) never meets it.
`;

export interface ShimIo {
  stdout: { write(chunk: string): boolean };
  stderr: { write(chunk: string): boolean };
  env: NodeJS.ProcessEnv;
  cwd?: string;
  home?: string;
  /** The node and CLI baked into the shims (default: this process and this package's dist/cli.js). */
  node?: string;
  cli?: string;
}

function list(tools: readonly string[]): string {
  return tools.length === 0 ? 'none' : tools.join(', ');
}

/** `autopsy shim install|uninstall|status|session-start`: 0 done, 1 status found a problem (or session-start failed: hooks fail open), 2 error. */
export function runShim(argv: readonly string[], io: ShimIo): number {
  const sub = argv[0];
  const failCode = sub === 'session-start' ? 1 : 2;
  const say = (text: string): void => void io.stdout.write(`${text}\n`);
  const warn = (text: string): void => void io.stderr.write(`autopsy shim: ${text}\n`);
  let values;
  try {
    ({ values } = parseArgs({ args: argv.slice(1), allowPositionals: false, strict: true, options: { dir: { type: 'string' }, 'print-path': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }));
  } catch (error) {
    warn(`${(error as Error).message.split('\n')[0] ?? 'bad arguments'} (run autopsy shim --help)`);
    return failCode;
  }
  if (sub === undefined || sub === '--help' || sub === '-h' || sub === 'help' || values.help) {
    io.stdout.write(SHIM_USAGE);
    return sub === undefined ? 2 : 0;
  }
  const home = io.home ?? os.homedir();
  const dir = path.resolve(io.cwd ?? process.cwd(), values.dir ?? defaultShimDir(home));
  const install = (): ShimInstallResult => ensureShims({ dir, node: io.node ?? process.execPath, cli: io.cli ?? cliPath(), pathEnv: io.env['PATH'] ?? '' });
  try {
    switch (sub) {
      case 'install': {
        const result = install();
        const line = shimPathLine(result.dir);
        if (values['print-path']) {
          if (line === undefined) throw new ShimError(`${result.dir} cannot be put on PATH by a shell line safely; pass --dir with a plain path`);
          say(line);
          return 0;
        }
        say(`Autopsy shims in ${result.dir}: ${list(result.tools)}${result.written.length > 0 ? ` (written: ${list(result.written)})` : ' (already up to date)'}${result.removed.length > 0 ? `; removed: ${list(result.removed)}` : ''}`);
        say(line === undefined ? 'Put that folder first on PATH.' : `Put the folder first on PATH: ${line}`);
        return 0;
      }
      case 'uninstall': {
        const removed = removeShims(dir);
        say(removed.length === 0 ? `No Autopsy shims in ${dir}.` : `Removed the Autopsy shims from ${dir}: ${list(removed)}. Remove the PATH line too, if you added one.`);
        return 0;
      }
      case 'status': {
        const state = shimState(dir, io.env['PATH'] ?? '');
        say(`Autopsy shims in ${state.dir}: ${list(state.installed)}`);
        if (state.manifest) say(`  check: ${state.manifest.node} ${state.manifest.cli} (autopsy ${state.manifest.version})`);
        say(
          state.onPath.at === 'first'
            ? '  PATH: first, so node, npm and npx resolve to the shims'
            : state.onPath.at === 'later'
              ? `  PATH: on it, but after ${state.onPath.after}, which is searched first`
              : '  PATH: not on it in this shell',
        );
        for (const problem of state.problems) say(`  problem: ${problem}`);
        return state.problems.length === 0 ? 0 : 1;
      }
      case 'session-start': {
        const result = install();
        const line = shimPathLine(result.dir);
        if (line === undefined) throw new ShimError(`${result.dir} cannot be put on PATH by a shell line safely; pass --dir with a plain path`);
        const envFile = io.env['CLAUDE_ENV_FILE'];
        if (envFile === undefined || envFile === '') {
          warn(`CLAUDE_ENV_FILE is not set (not a Claude Code SessionStart hook?): the shims are installed in ${result.dir} but not put on PATH`);
          return 0;
        }
        let text = '';
        try {
          text = readFileSync(envFile, 'utf8');
        } catch {
          // A new file.
        }
        if (!text.split('\n').includes(line)) appendFileSync(envFile, `${text !== '' && !text.endsWith('\n') ? '\n' : ''}${line}\n`);
        say(
          `Autopsy runtime shims are first on PATH for this session's shell commands (${list(result.tools)}): before any of them runs, even from a Makefile, a script or a git hook, Autopsy verifies the project's node_modules and refuses a tampered one (exit ${SHIM_EXIT_BLOCK}, "Autopsy shim: BLOCKED"). If that happens, do not work around it: tell the user.`,
        );
        return 0;
      }
      default:
        warn(`unknown subcommand "${sub}" (run autopsy shim --help)`);
        return 2;
    }
  } catch (error) {
    warn((error as Error).message);
    return failCode;
  }
}
