#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GUARD_EXIT, runGuard, runShimCheck } from './guard.js';
import { runShim } from './shim.js';
import { checkCacheDir, checkLauncher, currentLauncher, emptyScanError, GateError, gateResult, levenshtein, locateProject, onlyError } from './gate.js';
import type { Launcher, ProjectLocation } from './gate.js';
import { advisoryExaminer, AdvisoryError, advisoryScope, createAdvisoryClient, emptyTally, ledgerPairs, lookedNothingUp, publicRegistryHosts, unnamedPorts } from './consult/advisories.js';
import { buildSeal, DEFAULT_SEAL_FILE, readSeal, sealExaminer, sealRecorder, sealReference, isDescriptorPath, writeAtomic, writeSeal } from './consult/seal.js';
import type { SealFile } from './consult/seal.js';
import { assertNpmInstall, LedgerError, readLedger } from './lockfile.js';
import { startMcpServer } from './mcp.js';
import { colorEnabled, createStyle } from './render/ansi.js';
import { githubAnnotations, githubError, githubStepSummary } from './render/github.js';
import { createLiveView } from './render/live.js';
import type { LiveView } from './render/live.js';
import { clean, formatReport, formatTail, formatVerdict } from './render/report.js';
import { toSarif } from './render/sarif.js';
import type { ReportOptions } from './render/report.js';
import { DEFAULT_CONCURRENCY, scan } from './scan.js';
import { EXIT } from './types.js';
import type { Examiner, ScanOptions, ScanResult } from './types.js';
import { exitCodeFor } from './verdict.js';
import { VERSION } from './version.js';

/**
 * `autopsy`: argument parsing, output modes and exit codes
 * (.kiro/specs/cli-and-ci, Requirements 2 and 3).
 */

export interface OutStream {
  write(chunk: string): boolean;
  isTTY?: boolean;
  columns?: number;
}

export interface CliIo {
  stdout: OutStream;
  stderr: OutStream;
  env: NodeJS.ProcessEnv;
  /** Directory that relative paths are resolved against (default process.cwd()). */
  cwd?: string;
  /** The MCP server's input (default process.stdin). */
  stdin?: NodeJS.ReadableStream;
  /** Replaces the scan (tests). */
  scan?: (opts: ScanOptions) => Promise<ScanResult>;
  /** Replaces the project lookup (tests whose scan is scripted). */
  locate?: (dir: string) => ProjectLocation;
  /** Who is running (default: this process). */
  launcher?: Launcher;
  /** Replaces fetch for the advisory database (tests). */
  fetch?: typeof fetch;
  /** `autopsy guard`'s speed-cache folder (tests). */
  guardStateDir?: string;
  /** ~ for `autopsy shim` (tests). */
  home?: string;
}


/**
 * JSON for stdout and --report. Valid JSON that parses to the same value,
 * but C1, BiDi and line-separator characters are \u-escaped (a terminal or a
 * log viewer never sees them raw) and "##[" is written "##\u005b", so the
 * Actions runner's legacy "##[command]" parser cannot fire on a package name.
 */
export function safeJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
    .replace(/[\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .replace(/##\[/g, '##\\u005b');
}

export const USAGE = `Usage: autopsy [scan] [dir] [options]
       autopsy seal [dir] [--out <file>] [options]
       autopsy guard [--event pre|post] [options] < hook-event.json
       autopsy shim install|uninstall|status|session-start [--dir <dir>]
       autopsy mcp

Reanimates every package in node_modules from its published tarball and
runs an autopsy crew: ALIVE (matches what was published) or MONSTER
(something was stitched in after publication). dir defaults to "."; from a
subdirectory, the nearest parent with a package-lock.json is scanned, as
npm would. dir may also be the lockfile itself.

Options:
  --offline           use the npm cache only; never touch the network
  --strict            exit 3 when any body cannot be verified (UNKNOWN)
  --only <name>       examine only this package, at every install path (repeatable)
  --json              print the ScanResult as JSON and nothing else
  --report <file>     also write the ScanResult as JSON to <file>
  --sarif <file>      also write SARIF 2.1.0 to <file>, for GitHub code scanning
  --against <seal>    also hold node_modules to a seal made by \`autopsy seal\`
  --seal-digest <sri> refuse the seal unless its digest is exactly this
  --advisories        also look every release up in the OSV malware advisories
                      (sends package names and versions to api.osv.dev)
  --all               list every ALIVE body, however many
  --verbose           also show info findings of the bodies listed; beyond 40
                      examined, unscarred ALIVE bodies are listed only with --all
  --concurrency <n>   patients on the table at once (default ${DEFAULT_CONCURRENCY})
  --registry <url>    registry (default: $npm_config_registry or https://registry.npmjs.org)
  --cache <dir>       npm cache root (default: $npm_config_cache or ~/.npm)
  --no-color          no colour (also NO_COLOR=1); --color forces it
  -v, --version       print the version
  -h, --help          print this help

Commands:
  scan                the autopsy (default)
  seal                the autopsy, then a seal of node_modules as it is now
                      (--out, default ${DEFAULT_SEAL_FILE} in the project); refused
                      when a body is a MONSTER. Run it right after a trusted install,
                      installed the way it will be scanned (npm ci --ignore-scripts).
  guard               an agent hook (Kiro, Claude Code): before a shell command
                      that runs project code, verify node_modules and block it
                      on a MONSTER; give npm installs --ignore-scripts and verify
                      them after (\`autopsy guard --help\`)
  shim                runtime shims: node, npm, npx, … wrappers that verify
                      node_modules before a script, Makefile or git hook runs
                      them (\`autopsy shim --help\`)
  mcp                 serve the autopsy as MCP tools over stdio

Exit codes: 0 ALIVE · 1 MONSTER · 2 error · 3 UNKNOWN (under --strict, or
when not a single body could be verified)
Behind an HTTPS proxy, set NODE_USE_ENV_PROXY=1 so Node's fetch uses it.
Registries that need authentication are not supported: their bodies are UNKNOWN.
`;

export class UsageError extends Error {
  override name = 'UsageError';
}

export interface CliArgs {
  command: 'scan' | 'seal' | 'mcp' | 'help' | 'version';
  dir: string;
  offline: boolean;
  strict: boolean;
  json: boolean;
  all: boolean;
  verbose: boolean;
  only: string[];
  /** --report: also write the ScanResult JSON here. */
  report?: string;
  concurrency?: number;
  registry?: string;
  cache?: string;
  /** true: --color, false: --no-color, undefined: detect. */
  color?: boolean;
  /** --sarif: also write SARIF 2.1.0 here. */
  sarif?: string;
  /** --against: hold node_modules to this seal. */
  against?: string;
  /** --seal-digest: the digest the seal must carry. */
  sealDigest?: string;
  /** --out (seal): where the seal is written. */
  out?: string;
  /** --advisories: look every release up in OSV's malware advisories. */
  advisories: boolean;
}

const MAX_CONCURRENCY = 256;

/** parseArgs errors in one short line, without its advice about positionals and '--'. */
function usageMessage(error: unknown): string {
  const { code, message } = error as { code?: string; message?: string };
  const text = message ?? String(error);
  const option = /'(-{1,2}[^' <]+)/.exec(text)?.[1] ?? 'an option';
  if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') return `unknown option ${option}`;
  if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
    if (/does not take an argument/.test(text)) return `${option} takes no value`;
    if (/ambiguous/.test(text)) return `${option} needs a value (write ${option}=<value> for a value that starts with "-")`;
    return `${option} needs a value`;
  }
  return text.split('\n')[0] ?? text;
}

const COMMANDS = ['scan', 'seal', 'guard', 'shim', 'mcp', 'help', 'version'];

/** The command a word was probably meant to be: one edit away, or two for a longer word with the right first letter. */
function commandTypo(word: string): string | undefined {
  return COMMANDS.find((c) => {
    const d = levenshtein(word.toLowerCase(), c);
    return d === 1 || (d === 2 && word.length >= 4 && word[0]?.toLowerCase() === c[0]);
  });
}

/** Parses argv (without node and the script); `cwd` is where a bare folder argument is looked for. Throws UsageError. */
export function parseCli(argv: readonly string[], cwd: string = process.cwd()): CliArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        offline: { type: 'boolean' },
        strict: { type: 'boolean' },
        json: { type: 'boolean' },
        all: { type: 'boolean' },
        verbose: { type: 'boolean' },
        only: { type: 'string', multiple: true },
        concurrency: { type: 'string' },
        registry: { type: 'string' },
        cache: { type: 'string' },
        report: { type: 'string' },
        sarif: { type: 'string' },
        against: { type: 'string' },
        'seal-digest': { type: 'string' },
        out: { type: 'string' },
        advisories: { type: 'boolean' },
        color: { type: 'boolean' },
        'no-color': { type: 'boolean' },
        version: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw new UsageError(usageMessage(error));
  }
  const { values, positionals } = parsed;
  const rest = [...positionals];
  let command: CliArgs['command'] = 'scan';
  const named = rest[0] === 'scan' || rest[0] === 'seal' || rest[0] === 'mcp';
  if (named) command = rest.shift() as 'scan' | 'seal' | 'mcp';
  else if (rest[0] === 'help' || rest[0] === 'version') return { ...defaults(), command: rest[0] };
  if (command === 'mcp' && (rest.length > 0 || Object.keys(values).some((k) => k !== 'help'))) {
    throw new UsageError('`autopsy mcp` takes no arguments; tools receive their options from the client');
  }
  // `autopsy seel app`: a mistyped command reads as a path, so name the command it was probably meant to be.
  const typo = !named && !values.help && rest[0] !== undefined ? commandTypo(rest[0]) : undefined;
  if (typo !== undefined && (rest.length > 1 || !existsSync(path.resolve(cwd, rest[0] as string)))) {
    throw new UsageError(`unknown command "${rest[0] as string}" (did you mean ${typo}?)`);
  }
  if (rest.length > 1) throw new UsageError(`unexpected argument: ${rest[1]}`);
  if (values.help) command = 'help';
  else if (values.version) command = 'version';

  const args: CliArgs = {
    ...defaults(),
    command,
    dir: rest[0] ?? '.',
    offline: values.offline === true,
    strict: values.strict === true,
    json: values.json === true,
    all: values.all === true,
    verbose: values.verbose === true,
    only: (values.only ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter((v) => v !== ''),
  };
  if (values.only !== undefined && args.only.length === 0) throw new UsageError('--only needs a package name');
  if (values.concurrency !== undefined) {
    const n = Number(values.concurrency);
    if (!/^\d+$/.test(values.concurrency) || n < 1 || n > MAX_CONCURRENCY) {
      throw new UsageError(`--concurrency must be an integer from 1 to ${MAX_CONCURRENCY}, got "${values.concurrency}"`);
    }
    args.concurrency = n;
  }
  if (values.registry !== undefined) {
    if (!/^https?:\/\/[^\s]+$/i.test(values.registry)) throw new UsageError(`--registry must be an http(s) URL, got "${values.registry}"`);
    args.registry = values.registry;
  }
  if (values.cache !== undefined) {
    if (values.cache === '') throw new UsageError('--cache needs a directory');
    args.cache = values.cache;
  }
  if (values.report !== undefined) {
    if (values.report === '') throw new UsageError('--report needs a file');
    args.report = values.report;
  }
  for (const [flag, value] of [
    ['--sarif', values.sarif],
    ['--against', values.against],
    ['--out', values.out],
  ] as const) {
    if (value === '') throw new UsageError(`${flag} needs a file`);
  }
  if (values.sarif !== undefined) args.sarif = values.sarif;
  if (values.against !== undefined) args.against = values.against;
  if (values.out !== undefined) args.out = values.out;
  if (values['seal-digest'] !== undefined) {
    if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(values['seal-digest'])) throw new UsageError(`--seal-digest must be a sha512 SRI as \`autopsy seal\` prints it (sha512-…), got "${values['seal-digest']}"`);
    if (values.against === undefined) throw new UsageError('--seal-digest pins the seal given with --against; pass --against <seal> too');
    args.sealDigest = values['seal-digest'];
  }
  args.advisories = values.advisories === true;
  if (args.advisories && args.offline) throw new UsageError('--advisories asks the OSV database online; it cannot be combined with --offline');
  if (command === 'seal') {
    if (args.only.length > 0) throw new UsageError('`autopsy seal` seals every package; --only is for scan');
    if (args.against !== undefined) throw new UsageError('`autopsy seal` makes a seal; --against is for scan');
    if (args.sarif !== undefined) throw new UsageError('`autopsy seal` writes a seal; --sarif is for scan');
  } else if (args.out !== undefined && command === 'scan') {
    throw new UsageError('--out names the file `autopsy seal` writes; for the scan\'s JSON use --report');
  }
  if (values['no-color']) args.color = false;
  else if (values.color) args.color = true;
  return args;
}

function defaults(): CliArgs {
  return { command: 'scan', dir: '.', offline: false, strict: false, json: false, all: false, verbose: false, only: [], advisories: false };
}

function defaultIo(): CliIo {
  return { stdout: process.stdout, stderr: process.stderr, env: process.env, stdin: process.stdin };
}

/** A live view needs a real terminal that understands cursor movement. */
function wantsLiveView(io: CliIo, args: CliArgs): boolean {
  return !args.json && io.stdout.isTTY === true && io.env['TERM'] !== 'dumb';
}

/** Restores the terminal if the scan is interrupted. */
function guardTerminal(view: LiveView, io: CliIo): () => void {
  const onSignal = (signal: NodeJS.Signals): void => {
    view.stop();
    io.stderr.write(`\nautopsy: interrupted (${signal})\n`);
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  const onExit = (): void => view.stop();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  process.once('exit', onExit);
  return () => {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    process.removeListener('exit', onExit);
  };
}

/** The real path when there is one: a workspace reached through a symlink must still compare equal. */
function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

function reportGithub(result: ScanResult, io: CliIo, args: CliArgs): void {
  if (io.env['GITHUB_ACTIONS'] !== 'true') return;
  const workspace = io.env['GITHUB_WORKSPACE'];
  const opts = { root: realPath(result.root), ...(workspace ? { workspace: realPath(workspace) } : {}) };
  if (!args.json) {
    const lines = githubAnnotations(result, opts);
    if (lines.length > 0) io.stdout.write(`${lines.join('\n')}\n`);
  }
  const summaryFile = io.env['GITHUB_STEP_SUMMARY'];
  if (summaryFile) {
    try {
      appendFileSync(summaryFile, githubStepSummary(result, opts));
    } catch (error) {
      io.stderr.write(`autopsy: could not write the step summary to ${summaryFile}: ${(error as Error).message}\n`);
    }
  }
}

/** What `--against` and `--advisories` call in, and how they mark the result afterwards. */
interface Consults {
  consultants: Examiner[];
  decorate(result: ScanResult): ScanResult;
}

async function prepareConsults(args: CliArgs, io: CliIo, dir: string, cwd: string): Promise<Consults> {
  const consultants: Examiner[] = [];
  const marks: ((result: ScanResult) => ScanResult)[] = [];
  if (args.against !== undefined) {
    const file = path.resolve(cwd, args.against);
    const seal: SealFile = readSeal(file, args.sealDigest);
    consultants.push(sealExaminer(seal));
    marks.push((result) => ({ ...result, seal: sealReference(file, seal, result.root) }));
  }
  if (args.advisories) {
    const osvUrl = io.env['AUTOPSY_OSV_URL'];
    if (osvUrl !== undefined && osvUrl !== '' && !/^https?:\/\/\S+$/i.test(osvUrl)) throw new GateError(`AUTOPSY_OSV_URL must be an http(s) URL, got "${clean(osvUrl)}"`);
    const client = createAdvisoryClient({ ...(osvUrl ? { url: osvUrl } : {}), ...(io.fetch ? { fetch: io.fetch } : {}) });
    const ledger = readLedger(dir);
    const scope = advisoryScope(ledger, publicRegistryHosts(io.env));
    for (const host of unnamedPorts(ledger, scope.hosts)) {
      io.stderr.write(`autopsy: AUTOPSY_ADVISORY_REGISTRIES names ${clean(host.slice(0, host.lastIndexOf(':')))}, which means port 443, but the lockfile resolves from ${clean(host)}; name ${clean(host)} to look those packages up\n`);
    }
    // Nothing is sent for a tree the scan is about to refuse (no node_modules at all).
    if (existsSync(path.join(dir, 'node_modules'))) {
      try {
        const only = new Set(args.only);
        await client.prefetch(ledgerPairs(ledger, scope.publicPaths).filter(([name]) => only.size === 0 || only.has(name)));
      } catch (error) {
        if (error instanceof AdvisoryError) throw new GateError(`--advisories: ${error.message}; retry, or drop --advisories`);
        throw error;
      }
    }
    const tally = emptyTally();
    consultants.push(advisoryExaminer(client, scope, tally));
    marks.push((result) => {
      // A lookup that failed mid-scan (a stray, a drifted version) must not let its release pass unchecked.
      if (tally.failures.length > 0) {
        const more = tally.failures.length > 1 ? ` (+${tally.failures.length - 1} more)` : '';
        throw new GateError(`--advisories: could not look up ${tally.failures[0]}${more}; retry, or drop --advisories`);
      }
      // A gate that was asked for must not pass having checked nothing (a lockfile that resolves through a mirror).
      if (lookedNothingUp(tally)) {
        throw new GateError(
          `--advisories looked nothing up: none of the ${tally.ledgerSkipped.size || tally.skipped.size} installed packages resolves from the public npm registry, and names from other registries are never sent. If your registry mirrors registry.npmjs.org, name it in AUTOPSY_ADVISORY_REGISTRIES (its host, or on a server that also hosts private packages the proxy repository's URL prefix); otherwise drop --advisories`,
        );
      }
      const releases = new Set(result.patients.filter((p) => tally.flagged.has(p.id)).map((p) => `${p.name}@${p.version}`));
      return { ...result, advisories: { source: 'osv', checked: client.checked, malicious: releases.size, ...(tally.skipped.size > 0 ? { notLookedUp: tally.skipped.size } : {}) } };
    });
  }
  return { consultants, decorate: (result) => marks.reduce((r, mark) => mark(r), result) };
}

async function runScan(args: CliArgs, io: CliIo): Promise<number> {
  const cwd = io.cwd ?? process.cwd();
  // A report left by an earlier run must not outlive any failure of this one (see writeReport).
  if (args.report !== undefined) removeStaleReport(path.resolve(cwd, args.report));
  const style = createStyle(args.color ?? colorEnabled(io.stdout, undefined, io.env));
  const report: ReportOptions = { style, all: args.all, verbose: args.verbose };
  const located = (io.locate ?? locateProject)(path.resolve(cwd, args.dir));
  checkLauncher(located.dir, io.launcher ?? currentLauncher(io.env));
  if (located.requested !== undefined) io.stderr.write(`autopsy: no lockfile in ${located.requested}; scanning the project at ${located.dir}\n`);
  const options: ScanOptions = { dir: located.dir, offline: args.offline, strict: args.strict };
  if (args.only.length > 0) options.only = args.only;
  if (args.concurrency !== undefined) options.concurrency = args.concurrency;
  if (args.registry !== undefined) options.registry = args.registry;
  if (args.cache !== undefined) {
    options.cache = path.resolve(cwd, args.cache);
    checkCacheDir(options.cache);
  }
  // Local refusals first: nothing is looked up for a run that is refused anyway.
  const sealFile = args.command === 'seal' ? path.resolve(cwd, args.out ?? path.join(located.dir, DEFAULT_SEAL_FILE)) : undefined;
  if (sealFile !== undefined) checkSealTarget(sealFile, located.dir);
  if (args.advisories) assertNpmInstall(located.dir);
  const consults = await prepareConsults(args, io, located.dir, cwd);
  const recorder = args.command === 'seal' ? sealRecorder() : undefined;
  const consultants = recorder ? [recorder.examiner, ...consults.consultants] : consults.consultants;
  if (consultants.length > 0) options.consultants = consultants;
  const run = io.scan ?? scan;
  const live = wantsLiveView(io, args);

  // DG-SEC-03: in Actions, nothing the report quotes may act as a workflow
  // command. Report text is printed between ::stop-commands::<token> and
  // ::<token>::, with an unguessable token; only the annotations follow.
  const github = io.env['GITHUB_ACTIONS'] === 'true' && !args.json;
  const token = github ? randomBytes(16).toString('hex') : '';
  if (github) io.stdout.write(`::stop-commands::${token}\n`);
  let result: ScanResult;
  try {
    result = await examine(args, io, options, report, live, run, cwd, consults.decorate);
    if (recorder && sealFile !== undefined) sealIt(result, recorder.snapshots, sealFile, args, io, report);
    writeReport(result, args, cwd);
    // The JSON verdict comes last too: stdout must not claim a verdict for a run that then failed (exit 2).
    if (args.json) io.stdout.write(`${safeJson(result)}\n`);
  } finally {
    if (github) io.stdout.write(`::${token}::\n`);
  }
  reportGithub(result, io, args);
  return exitCodeFor(result.verdict);
}

/**
 * The report goes last, after the SARIF file and the seal: the GitHub Action (and any script)
 * reads its verdict, so it must not exist when an earlier write failed.
 */
function writeReport(result: ScanResult, args: CliArgs, cwd: string): void {
  if (args.report === undefined) return;
  const file = path.resolve(cwd, args.report);
  try {
    writeAtomic(file, `${safeJson(result)}\n`);
  } catch (error) {
    throw new GateError(`could not write the --report file ${file}: ${(error as Error).message}`);
  }
}

function removeStaleReport(file: string): void {
  try {
    // A symlink goes too (never its target): writeAtomic replaces it anyway, and it must not keep pointing at a verdict.
    if (isDescriptorPath(file)) return;
    const stat = lstatSync(file);
    if (stat.isFile() || stat.isSymbolicLink()) rmSync(file);
  } catch {
    // Nothing there, or nothing we may remove: the write itself will say so.
  }
}

/** The seal must not live in the tree it vouches for. */
function checkSealTarget(file: string, root: string): void {
  const modules = realPath(path.join(realPath(root), 'node_modules'));
  const relative = path.relative(modules, path.join(realPath(path.dirname(file)), path.basename(file)));
  if (relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))) {
    throw new GateError(`refusing to write the seal inside ${modules}, the tree it vouches for; pass --out with a path outside node_modules`);
  }
}

/** A path as the user would type it: relative when inside cwd, else absolute. */
function shownPath(cwd: string, file: string): string {
  const relative = path.relative(cwd, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) ? relative : path.resolve(file);
}

/** Quotes a word for a POSIX shell when it needs it. */
function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/** `autopsy seal`, after the scan: refuse a MONSTER, else write the seal and say how to pin it. */
function sealIt(result: ScanResult, snapshots: Parameters<typeof buildSeal>[1], file: string, args: CliArgs, io: CliIo, o: ReportOptions): void {
  const { style } = o;
  const say = (line: string): void => {
    (args.json ? io.stderr : io.stdout).write(`${line}\n`);
  };
  if (result.verdict === 'MONSTER') {
    const malware = result.patients.some((p) => p.verdict === 'MONSTER' && p.organs.some((r) => r.organ === 'advisories' && r.findings.some((f) => f.severity === 'critical')));
    const fix = malware ? 'Remove the known malicious release (or the dependency that pulls it in), reinstall, scan again, then seal.' : 'Reinstall with `npm ci`, scan again, then seal.';
    say(`\n${style.bold(style.red('⚱ Not sealed:'))} a seal records a trusted install, and ${result.summary.monster} ${result.summary.monster === 1 ? 'body is a MONSTER' : 'bodies are MONSTERS'}. ${fix}`);
    return;
  }
  if (result.verdict === 'UNKNOWN' && args.strict) {
    say(`\n${style.bold(style.yellow('⚱ Not sealed:'))} --strict, and ${result.summary.unknown} ${result.summary.unknown === 1 ? 'body' : 'bodies'} could not be verified.`);
    return;
  }
  let seal: SealFile;
  try {
    seal = buildSeal(result, snapshots);
    writeSeal(file, seal);
  } catch (error) {
    throw new GateError(`could not write the seal ${file}: ${(error as Error).message}`);
  }
  const count = Object.keys(seal.packages).length;
  const cwd = io.cwd ?? process.cwd();
  const shown = shownPath(cwd, file);
  const project = path.resolve(result.root) === path.resolve(cwd) ? '' : ` ${shellWord(shownPath(cwd, result.root))}`;
  const unknown = result.summary.unknown;
  say('');
  say(`${style.magenta('⚱')}  ${style.bold(`Sealed ${count} ${count === 1 ? 'body' : 'bodies'}`)} into ${clean(shown)}${unknown > 0 ? style.yellow(` (${unknown} UNKNOWN, sealed as found)`) : ''}`);
  say(style.dim(`   digest ${seal.digest}`));
  say(style.dim(`   later: autopsy scan${clean(project)} --against ${clean(shellWord(shown))} --seal-digest ${seal.digest}`));
  if (result.verdict === 'UNKNOWN') say(style.yellow('   The seal was written, but this run exits 3: not one body could be checked against its published body.'));
}

/** The scan, the gate and everything printed about it (but not the annotations). */
async function examine(
  args: CliArgs,
  io: CliIo,
  options: ScanOptions,
  report: ReportOptions,
  live: boolean,
  run: (opts: ScanOptions) => Promise<ScanResult>,
  cwd: string,
  decorate: (result: ScanResult) => ScanResult = (r) => r,
): Promise<ScanResult> {
  let scanned: ScanResult;
  if (live) {
    const width = io.stdout.columns !== undefined && io.stdout.columns > 0 ? io.stdout.columns : undefined;
    if (width !== undefined) report.width = width;
    const view = createLiveView(io.stdout, { ...report, version: VERSION, offline: args.offline });
    const unguard = guardTerminal(view, io);
    try {
      scanned = await run({ ...options, onEvent: (event) => view.onEvent(event) });
    } finally {
      view.stop();
      unguard();
    }
  } else {
    scanned = await run(options);
  }

  // Req 1.7–1.9: a scan that examined nothing is refused, never passed.
  const refusal = (args.only.length > 0 ? onlyError(scanned, args.only) : undefined) ?? emptyScanError(scanned);
  if (refusal !== undefined) throw new GateError(refusal);
  const result = decorate(gateResult(scanned));

  if (args.sarif !== undefined) {
    const file = path.resolve(cwd, args.sarif);
    let lockfileText: string | undefined;
    try {
      lockfileText = readFileSync(result.lockfile, 'utf8');
    } catch {
      // Results then point at the lockfile's first line.
    }
    const workspace = io.env['GITHUB_WORKSPACE'];
    const base = realPath(workspace !== undefined && workspace !== '' ? workspace : cwd);
    try {
      writeAtomic(file, `${safeJson(toSarif({ ...result, root: realPath(result.root), lockfile: realPath(result.lockfile) }, { base, ...(lockfileText === undefined ? {} : { lockfileText }) }))}\n`);
    } catch (error) {
      throw new GateError(`could not write the --sarif file ${file}: ${(error as Error).message}`);
    }
  }
  // With --json, runScan prints the document once every file is written.
  if (args.json) return result;
  if (live && result.patients.length > 0) {
    const tail = formatTail(result, report);
    io.stdout.write(`${tail === '' ? '' : `${tail}\n\n`}${formatVerdict(result, report)}\n`);
  } else {
    // The live view prints nothing for an empty scan, so it gets the whole report.
    io.stdout.write(formatReport(result, report));
  }
  return result;
}

/** One line on stderr (and one annotation in GitHub Actions) for an exit-2 failure. */
function fail(io: CliIo, message: string, json: boolean): number {
  io.stderr.write(`autopsy: ${message}\n`);
  if (io.env['GITHUB_ACTIONS'] === 'true') (json ? io.stderr : io.stdout).write(`${githubError(message)}\n`);
  return EXIT.ERROR;
}

/** Runs the CLI and resolves to the exit code; never calls process.exit itself (except on a signal mid-scan). */
export async function main(argv: readonly string[], io: CliIo = defaultIo()): Promise<number> {
  // The guard speaks the agent-hook contract (0 allow, 2 block, else warn), with options of its own.
  if (argv[0] === 'guard') {
    return runGuard(argv.slice(1), {
      stdin: io.stdin ?? process.stdin,
      stdout: io.stdout,
      stderr: io.stderr,
      env: io.env,
      ...(io.cwd !== undefined ? { cwd: io.cwd } : {}),
      ...(io.scan !== undefined ? { scan: io.scan } : {}),
      ...(io.launcher !== undefined ? { launcher: io.launcher } : {}),
      ...(io.guardStateDir !== undefined ? { stateDir: io.guardStateDir } : {}),
    });
  }
  // The shims' check speaks to a shell script: 0 run, 2 MONSTER, else the check failed (the shim fails open).
  if (argv[0] === 'shim' && argv[1] === 'check') {
    return runShimCheck(argv.slice(2), {
      stdout: io.stdout,
      stderr: io.stderr,
      env: io.env,
      ...(io.cwd !== undefined ? { cwd: io.cwd } : {}),
      ...(io.scan !== undefined ? { scan: io.scan } : {}),
      ...(io.launcher !== undefined ? { launcher: io.launcher } : {}),
      ...(io.guardStateDir !== undefined ? { stateDir: io.guardStateDir } : {}),
      ...(io.home !== undefined ? { home: io.home } : {}),
    });
  }
  if (argv[0] === 'shim') {
    return runShim(argv.slice(1), { stdout: io.stdout, stderr: io.stderr, env: io.env, ...(io.cwd !== undefined ? { cwd: io.cwd } : {}), ...(io.home !== undefined ? { home: io.home } : {}) });
  }
  let args: CliArgs;
  try {
    args = parseCli(argv, io.cwd ?? process.cwd());
  } catch (error) {
    return fail(io, `${(error as Error).message} (run autopsy --help)`, argv.includes('--json'));
  }
  try {
    switch (args.command) {
      case 'help':
        io.stdout.write(USAGE);
        return EXIT.ALIVE;
      case 'version':
        io.stdout.write(`${VERSION}\n`);
        return EXIT.ALIVE;
      case 'mcp': {
        const server = startMcpServer({
          input: io.stdin ?? process.stdin,
          output: io.stdout,
          log: (msg) => io.stderr.write(`autopsy mcp: ${msg}\n`),
        });
        await server.closed;
        return EXIT.ALIVE;
      }
      case 'scan':
      case 'seal':
        return await runScan(args, io);
    }
  } catch (error) {
    if (error instanceof LedgerError || error instanceof GateError) return fail(io, error.message, args.json);
    const err = error instanceof Error ? error : new Error(String(error));
    if (io.env['AUTOPSY_DEBUG'] && err.stack) io.stderr.write(`${err.stack}\n`);
    return fail(io, `unexpected error: ${err.message.split('\n')[0] ?? ''}`, args.json);
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

/** What guardProcess needs of `process` (tests pass a fake). */
export interface GuardedProcess {
  stdout: { on(event: 'error', listener: (error: NodeJS.ErrnoException) => void): unknown };
  stderr: { write(chunk: string): unknown; on(event: 'error', listener: (error: Error) => void): unknown };
  on(event: 'uncaughtException' | 'unhandledRejection', listener: (error: unknown) => void): unknown;
  exit(code: number): void;
}

/**
 * A reader that goes away (`autopsy --json | head`) is not an error: exit
 * quietly with the verdict's code once it is known. Any other write failure
 * (a full disk) is one line and exit 2. Nothing ever prints a stack trace.
 */
export function guardProcess(proc: GuardedProcess = process, failCode: number = EXIT.ERROR): { settle(code: number): void; readonly decided: boolean } {
  let settled: number | undefined;
  let readerGone = false;
  /** Set when the guard itself ends the run with a message (a crash, a failed write). */
  let stopped = false;
  const say = (line: string): void => {
    try {
      proc.stderr.write(`autopsy: ${line}\n`);
    } catch {
      // stderr is gone too: the exit code has to speak.
    }
  };
  proc.stdout.on('error', (error) => {
    if (readerGone) return;
    if (error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED') {
      readerGone = true;
      if (settled !== undefined) proc.exit(settled);
      return;
    }
    stopped = true;
    say(`cannot write to stdout: ${error.message}`);
    proc.exit(failCode);
  });
  proc.stderr.on('error', () => undefined);
  const crash = (error: unknown): void => {
    stopped = true;
    say(`unexpected error: ${error instanceof Error ? error.message : String(error)}`);
    proc.exit(failCode);
  };
  proc.on('uncaughtException', crash);
  proc.on('unhandledRejection', crash);
  return {
    settle(code) {
      settled = code;
      if (readerGone) proc.exit(code);
    },
    get decided() {
      return settled !== undefined || stopped;
    },
  };
}

/**
 * The exit code for a run that dies before it decides: 2 (error) for the
 * autopsy; for `autopsy guard`, 1 (warn, allow: it fails open) or 2 under
 * --fail-closed; 1 for `autopsy shim check` (never 2, which the shim reads as
 * a MONSTER) and `autopsy shim session-start` (a hook that fails open).
 */
export function failureCode(argv: readonly string[]): number {
  if (argv[0] === 'shim') return argv[1] === 'check' || argv[1] === 'session-start' ? GUARD_EXIT.WARN : EXIT.ERROR;
  if (argv[0] !== 'guard') return EXIT.ERROR;
  return argv.includes('--fail-closed') ? GUARD_EXIT.BLOCK : GUARD_EXIT.WARN;
}

if (isEntryPoint()) {
  const argv = process.argv.slice(2);
  const failCode = failureCode(argv);
  const guard = guardProcess(process, failCode);
  // Should the event loop ever drain before main settles (a lost promise), that is an error, never a pass.
  process.exitCode = failCode;
  process.on('exit', (code) => {
    // 130/143: an interrupt, which guardTerminal has already reported.
    if (!guard.decided && code !== 130 && code !== 143) process.stderr.write('autopsy: the run stopped before it finished; nothing was decided, so this is not a pass\n');
  });
  void main(argv).then((code) => {
    process.exitCode = code;
    guard.settle(code);
    // Idle keep-alive sockets must not hold the verdict hostage.
    setTimeout(() => process.exit(code), 1000).unref();
  });
}
