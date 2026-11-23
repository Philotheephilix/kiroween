#!/usr/bin/env node
import { appendFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { LedgerError } from './lockfile.js';
import { startMcpServer } from './mcp.js';
import { colorEnabled, createStyle } from './render/ansi.js';
import { githubAnnotations, githubStepSummary } from './render/github.js';
import { createLiveView } from './render/live.js';
import type { LiveView } from './render/live.js';
import { formatReport, formatTail, formatVerdict } from './render/report.js';
import type { ReportOptions } from './render/report.js';
import { DEFAULT_CONCURRENCY, scan } from './scan.js';
import { EXIT } from './types.js';
import type { ScanOptions, ScanResult } from './types.js';
import { exitCodeFor } from './verdict.js';
import { VERSION } from './version.js';

/**
 * `depguard`: argument parsing, output modes and exit codes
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
}

export const USAGE = `Usage: depguard [scan] [dir] [options]
       depguard mcp

Reanimates every package in node_modules from its published tarball and
runs an autopsy crew: ALIVE (matches what was published) or MONSTER
(something was stitched in after publication). dir defaults to ".".

Options:
  --offline           use the npm cache only; never touch the network
  --strict            exit 3 when a body cannot be reanimated (UNKNOWN)
  --only <name>       examine only this package, at every install path (repeatable)
  --json              print the ScanResult as JSON and nothing else
  --all               list every ALIVE body, however many
  --verbose           show info findings too
  --concurrency <n>   patients on the table at once (default ${DEFAULT_CONCURRENCY})
  --registry <url>    registry (default: $npm_config_registry or https://registry.npmjs.org)
  --cache <dir>       npm cache root (default: $npm_config_cache or ~/.npm)
  --no-color          no colour (also NO_COLOR=1); --color forces it
  -v, --version       print the version
  -h, --help          print this help

Commands:
  scan                the autopsy (default)
  mcp                 serve the autopsy as MCP tools over stdio

Exit codes: 0 ALIVE · 1 MONSTER · 2 error · 3 UNKNOWN under --strict
Behind an HTTPS proxy, set NODE_USE_ENV_PROXY=1 so Node's fetch uses it.
Registries that need authentication are not supported: their bodies are UNKNOWN.
`;

export class UsageError extends Error {
  override name = 'UsageError';
}

export interface CliArgs {
  command: 'scan' | 'mcp' | 'help' | 'version';
  dir: string;
  offline: boolean;
  strict: boolean;
  json: boolean;
  all: boolean;
  verbose: boolean;
  only: string[];
  concurrency?: number;
  registry?: string;
  cache?: string;
  /** true: --color, false: --no-color, undefined: detect. */
  color?: boolean;
}

const MAX_CONCURRENCY = 256;

/** Parses argv (without node and the script). Throws UsageError. */
export function parseCli(argv: readonly string[]): CliArgs {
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
        color: { type: 'boolean' },
        'no-color': { type: 'boolean' },
        version: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  const rest = [...positionals];
  let command: CliArgs['command'] = 'scan';
  if (rest[0] === 'scan' || rest[0] === 'mcp') command = rest.shift() as 'scan' | 'mcp';
  if (command === 'mcp' && (rest.length > 0 || Object.keys(values).some((k) => k !== 'help'))) {
    throw new UsageError('`depguard mcp` takes no arguments; tools receive their options from the client');
  }
  if (rest.length > 1) throw new UsageError(`unexpected argument: ${rest[1]}`);
  if (values.help) command = 'help';
  else if (values.version) command = 'version';

  const args: CliArgs = {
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
  if (values['no-color']) args.color = false;
  else if (values.color) args.color = true;
  return args;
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
    io.stderr.write(`\ndepguard: interrupted (${signal})\n`);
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

function reportGithub(result: ScanResult, io: CliIo, args: CliArgs): void {
  if (io.env['GITHUB_ACTIONS'] !== 'true') return;
  if (!args.json) {
    const lines = githubAnnotations(result, { workspace: io.env['GITHUB_WORKSPACE'] });
    if (lines.length > 0) io.stdout.write(`${lines.join('\n')}\n`);
  }
  const summaryFile = io.env['GITHUB_STEP_SUMMARY'];
  if (summaryFile) {
    try {
      appendFileSync(summaryFile, githubStepSummary(result));
    } catch (error) {
      io.stderr.write(`depguard: could not write the step summary to ${summaryFile}: ${(error as Error).message}\n`);
    }
  }
}

async function runScan(args: CliArgs, io: CliIo): Promise<number> {
  const cwd = io.cwd ?? process.cwd();
  const style = createStyle(args.color ?? colorEnabled(io.stdout, undefined, io.env));
  const report: ReportOptions = { style, all: args.all, verbose: args.verbose };
  const options: ScanOptions = { dir: path.resolve(cwd, args.dir), offline: args.offline, strict: args.strict };
  if (args.only.length > 0) options.only = args.only;
  if (args.concurrency !== undefined) options.concurrency = args.concurrency;
  if (args.registry !== undefined) options.registry = args.registry;
  if (args.cache !== undefined) options.cache = path.resolve(cwd, args.cache);
  const run = io.scan ?? scan;

  let result: ScanResult;
  if (wantsLiveView(io, args)) {
    const view = createLiveView(io.stdout, { ...report, version: VERSION, offline: args.offline });
    const unguard = guardTerminal(view, io);
    try {
      result = await run({ ...options, onEvent: (event) => view.onEvent(event) });
    } finally {
      view.stop();
      unguard();
    }
    const tail = formatTail(result, report);
    io.stdout.write(`${tail === '' ? '' : `${tail}\n\n`}${formatVerdict(result, report)}\n`);
  } else {
    result = await run(options);
    io.stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : formatReport(result, report));
  }
  if (args.only.length > 0 && result.summary.examined === 0) {
    io.stderr.write(`depguard: --only ${args.only.join(', ')} matched no installed package\n`);
  }
  reportGithub(result, io, args);
  return exitCodeFor(result.verdict);
}

/** Runs the CLI and resolves to the exit code; never calls process.exit itself (except on a signal mid-scan). */
export async function main(argv: readonly string[], io: CliIo = defaultIo()): Promise<number> {
  let args: CliArgs;
  try {
    args = parseCli(argv);
  } catch (error) {
    io.stderr.write(`depguard: ${(error as Error).message}\n\n${USAGE}`);
    return EXIT.ERROR;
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
          log: (msg) => io.stderr.write(`depguard mcp: ${msg}\n`),
        });
        await server.closed;
        return EXIT.ALIVE;
      }
      case 'scan':
        return await runScan(args, io);
    }
  } catch (error) {
    if (error instanceof LedgerError) {
      io.stderr.write(`depguard: ${error.message}\n`);
    } else {
      const err = error instanceof Error ? error : new Error(String(error));
      io.stderr.write(`depguard: unexpected error: ${err.message}\n${args.verbose && err.stack ? `${err.stack}\n` : ''}`);
    }
    return EXIT.ERROR;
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

if (isEntryPoint()) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
    // Idle keep-alive sockets must not hold the verdict hostage.
    setTimeout(() => process.exit(code), 1000).unref();
  });
}
