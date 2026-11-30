import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { guardProcess, main, parseCli, safeJson, USAGE, UsageError } from '../src/cli.js';
import type { CliIo } from '../src/cli.js';
import { GateError } from '../src/gate.js';
import { createStyle } from '../src/render/ansi.js';
import { formatReport } from '../src/render/report.js';
import type { PatientResult, ScanOptions, ScanResult } from '../src/types.js';
import { overallVerdict, summarize } from '../src/verdict.js';
import { VERSION } from '../src/version.js';
import { makeTempDir, removeDir } from './helpers/tarballs.js';

// ───────────────────────────── helpers ─────────────────────────────

interface Captured {
  io: CliIo;
  out: () => string;
  err: () => string;
  calls: ScanOptions[];
}

function capture(opts: { result?: ScanResult; tty?: boolean; env?: NodeJS.ProcessEnv; cwd?: string; scan?: CliIo['scan'] } = {}): Captured {
  const out: string[] = [];
  const err: string[] = [];
  const calls: ScanOptions[] = [];
  const io: CliIo = {
    stdout: { write: (c) => (out.push(c), true), isTTY: opts.tty ?? false, columns: 100 },
    stderr: { write: (c) => (err.push(c), true) },
    env: opts.env ?? {},
    cwd: opts.cwd ?? '/work',
    locate: (dir) => ({ dir }),
    scan:
      opts.scan ??
      (async (o) => {
        calls.push(o);
        if (!opts.result) throw new Error('no result scripted');
        o.onEvent?.({ type: 'start', root: opts.result.root, lockfile: opts.result.lockfile, total: opts.result.patients.length });
        for (const p of opts.result.patients) o.onEvent?.({ type: 'patient-done', result: p });
        o.onEvent?.({ type: 'done', result: opts.result });
        return opts.result;
      }),
  };
  return { io, out: () => out.join(''), err: () => err.join(''), calls };
}

function patient(name: string, verdict: PatientResult['verdict']): PatientResult {
  const vote = verdict === 'MONSTER' ? 'monster' : verdict === 'ALIVE' ? 'alive' : 'abstain';
  const findings = verdict === 'MONSTER' ? [{ organ: 'byte-diff' as const, severity: 'critical' as const, code: 'FILE_MODIFIED', message: 'index.js altered after publication (+1 −0)', file: 'index.js', detail: '+ evil()' }] : [];
  return { id: `node_modules/${name}`, name, version: '1.0.0', verdict, organs: [{ organ: 'byte-diff', vote, summary: 'summary', findings }] };
}

function result(patients: PatientResult[], strict = false, absent: ScanResult['absent'] = []): ScanResult {
  return {
    tool: { name: 'dependency-guard', version: VERSION },
    root: '/work/app',
    lockfile: '/work/app/package-lock.json',
    lockfileVersion: 3,
    offline: false,
    verdict: overallVerdict(patients, strict),
    summary: summarize(patients, 1500),
    patients,
    absent,
  };
}

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ───────────────────────────── parseCli ─────────────────────────────

describe('parseCli', () => {
  it('defaults to a scan of "."', () => {
    expect(parseCli([])).toEqual({ command: 'scan', dir: '.', offline: false, strict: false, json: false, all: false, verbose: false, only: [], advisories: false });
  });

  it('accepts `scan [dir]`, a bare dir, and every flag', () => {
    expect(parseCli(['scan', 'app']).dir).toBe('app');
    // A mistyped command is named as one, not taken for a missing folder.
    expect(() => parseCli(['seel', 'app'])).toThrow('unknown command "seel" (did you mean seal?)');
    expect(() => parseCli(['scna'])).toThrow('unknown command "scna" (did you mean scan?)');
    // `scan scan`: the folder is named scan, not a typo; --help wins; a folder that exists where the CLI runs is a folder.
    expect(parseCli(['scan', 'scna']).dir).toBe('scna');
    expect(parseCli(['seel', '--help']).command).toBe('help');
    const here = mkdtempSync(path.join(tmpdir(), 'dg-typo-'));
    mkdirSync(path.join(here, 'seed'));
    expect(parseCli(['seed'], here).dir).toBe('seed');
    expect(() => parseCli(['seed'], REPO)).toThrow('did you mean seal?');
    rmSync(here, { recursive: true });
    expect(parseCli(['app']).dir).toBe('app');
    expect(parseCli(['.']).dir).toBe('.');
    expect(parseCli(['app']).dir).toBe('app');
    const args = parseCli(['scan', 'x', '--offline', '--strict', '--json', '--all', '--verbose', '--only', 'a', '--only', 'b,@s/c', '--concurrency', '4', '--registry', 'https://r.example/', '--cache', 'c', '--no-color']);
    expect(args).toEqual({
      command: 'scan',
      dir: 'x',
      offline: true,
      strict: true,
      json: true,
      all: true,
      verbose: true,
      only: ['a', 'b', '@s/c'],
      concurrency: 4,
      registry: 'https://r.example/',
      cache: 'c',
      color: false,
      advisories: false,
    });
    expect(parseCli(['--color']).color).toBe(true);
  });

  it('recognises mcp, help and version', () => {
    expect(parseCli(['mcp']).command).toBe('mcp');
    expect(parseCli(['-h']).command).toBe('help');
    expect(parseCli(['scan', '--help']).command).toBe('help');
    expect(parseCli(['-v']).command).toBe('version');
  });

  it('rejects unknown flags, stray arguments and bad values', () => {
    expect(() => parseCli(['--bogus'])).toThrow(UsageError);
    expect(() => parseCli(['a', 'b'])).toThrow(/unexpected argument: b/);
    expect(() => parseCli(['mcp', '--offline'])).toThrow(/takes no arguments/);
    expect(() => parseCli(['--concurrency', '0'])).toThrow(/--concurrency/);
    expect(() => parseCli(['--concurrency', '1.5'])).toThrow(/--concurrency/);
    expect(() => parseCli(['--registry', 'ftp://x'])).toThrow(/--registry/);
    expect(() => parseCli(['--only', ','])).toThrow(/--only/);
    expect(() => parseCli(['--json=1'])).toThrow(UsageError);
  });

  // UX-13: one short line, without parseArgs' advice about positionals and '--'.
  it('words parseArgs errors in one short line', () => {
    expect(() => parseCli(['--bogus'])).toThrow(/^unknown option --bogus$/);
    expect(() => parseCli(['--only'])).toThrow(/^--only needs a value$/);
    expect(() => parseCli(['--json=1'])).toThrow(/^--json takes no value$/);
    expect(() => parseCli(['--concurrency', '-1'])).toThrow(/^--concurrency needs a value \(write --concurrency=<value>/);
  });

  // UX-14
  it('treats `help` and `version` as commands, and takes --report', () => {
    expect(parseCli(['help']).command).toBe('help');
    expect(parseCli(['version']).command).toBe('version');
    expect(parseCli(['--report', 'r.json']).report).toBe('r.json');
    expect(() => parseCli(['--report', ''])).toThrow(/--report needs a file/);
  });
});

// ───────────────────────────── main ─────────────────────────────

describe('main', () => {
  let work: string;
  beforeEach(async () => {
    work = await makeTempDir('depguard-cli-');
  });
  afterEach(async () => {
    await removeDir(work);
  });

  it('prints help and version to stdout with exit 0', async () => {
    const help = capture();
    expect(await main(['--help'], help.io)).toBe(0);
    expect(help.out()).toBe(USAGE);
    const version = capture();
    expect(await main(['-v'], version.io)).toBe(0);
    expect(version.out()).toBe(`${VERSION}\n`);
  });

  it('exits 2 with one line on stderr for a usage error', async () => {
    for (const argv of [['--frobnicate'], ['--only'], ['--concurrency', '-1'], ['--json=1'], ['a', 'b']]) {
      const c = capture();
      expect(await main(argv, c.io)).toBe(2);
      expect(c.out()).toBe('');
      expect(c.err()).toMatch(/^depguard: [^\n]+ \(run depguard --help\)\n$/);
    }
  });

  // UX-16
  it('explains in --help how --verbose and --all combine', () => {
    expect(USAGE).toMatch(/--verbose +also show info findings of the bodies listed; beyond 40\n +examined, unscarred ALIVE bodies are listed only with --all/);
  });

  it('exits 2 with the ledger error when there is no lockfile (real scan)', async () => {
    const c = capture({ cwd: work, scan: undefined });
    delete c.io.scan;
    delete c.io.locate;
    expect(await main(['--offline'], c.io)).toBe(2);
    expect(c.out()).toBe('');
    expect(c.err()).toContain(`depguard: No package-lock.json or npm-shrinkwrap.json in ${work}`);
  });

  it('forwards options to the scan, resolving paths against the working directory', async () => {
    const c = capture({ result: result([patient('a', 'ALIVE')]) });
    await main(['scan', 'app', '--offline', '--strict', '--only', 'a', '--concurrency', '3', '--registry', 'https://r.example', '--cache', work], c.io);
    expect(c.calls).toEqual([{ dir: path.resolve('/work', 'app'), offline: true, strict: true, only: ['a'], concurrency: 3, registry: 'https://r.example', cache: work }]);
  });

  it('exits 0 when ALIVE, 1 on a MONSTER, 3 when strict and UNKNOWN', async () => {
    expect(await main([], capture({ result: result([patient('a', 'ALIVE')]) }).io)).toBe(0);
    expect(await main([], capture({ result: result([patient('a', 'ALIVE'), patient('m', 'MONSTER')]) }).io)).toBe(1);
    expect(await main(['--strict'], capture({ result: result([patient('a', 'ALIVE'), patient('u', 'UNKNOWN')], true) }).io)).toBe(3);
    expect(await main([], capture({ result: result([patient('a', 'ALIVE'), patient('u', 'UNKNOWN')]) }).io)).toBe(0);
  });

  // UX-03
  it('never shows ALIVE when a body is UNKNOWN, and exits 3 when nothing was verified', async () => {
    const partial = capture({ result: result([patient('a', 'ALIVE'), patient('u', 'UNKNOWN')]) });
    expect(await main([], partial.io)).toBe(0);
    expect(partial.out()).toContain('VERDICT ? UNVERIFIED · 0 monster · 1 alive · 1 unknown');
    expect(partial.out()).not.toContain('VERDICT ✓ ALIVE');

    const none = capture({ result: result([patient('u', 'UNKNOWN'), patient('v', 'UNKNOWN')]) });
    expect(await main([], none.io)).toBe(3);
    expect(none.out()).toContain('VERDICT ? UNKNOWN · 0 monster · 0 alive · 2 unknown');
    expect(none.out()).toContain('Nothing was verified');
    const json = capture({ result: result([patient('u', 'UNKNOWN')]) });
    expect(await main(['--json'], json.io)).toBe(3);
    expect(JSON.parse(json.out())).toMatchObject({ verdict: 'UNKNOWN', summary: { alive: 0, unknown: 1 } });
  });

  // UX-05
  it('refuses a scan that found nothing installed (no node_modules)', async () => {
    const c = capture({ result: result([], false, [{ id: 'node_modules/a', name: 'a', version: '1.0.0', reason: 'missing' }]) });
    expect(await main(['--strict'], c.io)).toBe(2);
    expect(c.out()).toBe('');
    expect(c.err()).toBe('depguard: node_modules is missing or empty: run npm ci first (1 package in package-lock.json, none installed in /work/app)\n');
    const empty = capture({ result: result([]) });
    expect(await main([], empty.io)).toBe(0);
  });

  it('prints the plain report when stdout is not a terminal', async () => {
    const r = result([patient('m', 'MONSTER'), patient('a', 'ALIVE')]);
    const c = capture({ result: r });
    await main([], c.io);
    expect(c.out()).toBe(formatReport(r, { style: createStyle(false) }));
  });

  it('prints exactly one JSON document with --json', async () => {
    const r = result([patient('m', 'MONSTER')]);
    const c = capture({ result: r, tty: true, env: { GITHUB_ACTIONS: 'true' } });
    expect(await main(['--json'], c.io)).toBe(1);
    expect(JSON.parse(c.out())).toEqual(r);
  });

  it('colours a terminal, and honours --no-color and NO_COLOR', async () => {
    const r = result([patient('m', 'MONSTER')]);
    const forced = capture({ result: r, env: { FORCE_COLOR: '1' } });
    await main([], forced.io);
    expect(forced.out()).toContain('\x1b[31m');
    const off = capture({ result: r, env: { FORCE_COLOR: '1' } });
    await main(['--no-color'], off.io);
    expect(off.out()).not.toContain('\x1b');
    const noColor = capture({ result: r, tty: true, env: { NO_COLOR: '1' } });
    await main([], noColor.io);
    expect(noColor.out()).not.toContain('\x1b[3');
  });

  it('shows the live view on a terminal, then the verdict, and restores the cursor', async () => {
    const r = result([patient('m', 'MONSTER'), patient('a', 'ALIVE')]);
    const c = capture({ result: r, tty: true, env: { NO_COLOR: '1' } });
    expect(await main([], c.io)).toBe(1);
    const out = c.out();
    expect(out.startsWith('\x1b[?25l⚰  Dependency Guard')).toBe(true);
    expect(out).toContain('☠ MONSTER  m@1.0.0  node_modules/m');
    expect(out.lastIndexOf('\x1b[?25h')).toBeLessThan(out.indexOf('VERDICT ☠ MONSTER'));
    expect(out.endsWith('Reinstall with `npm ci` and find out how it got there.\n')).toBe(true);
  });

  it('uses the plain report on a dumb terminal', async () => {
    const r = result([patient('a', 'ALIVE')]);
    const c = capture({ result: r, tty: true, env: { TERM: 'dumb' } });
    await main([], c.io);
    expect(c.out()).not.toContain('\x1b');
  });

  it('annotates GitHub Actions and appends the step summary', async () => {
    const summary = path.join(work, 'summary.md');
    const r = result([patient('m', 'MONSTER')]);
    const c = capture({ result: r, env: { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary, GITHUB_WORKSPACE: '/work' } });
    expect(await main([], c.io)).toBe(1);
    expect(c.out()).toContain('::error file=app/node_modules/m/index.js,title=MONSTER m@1.0.0%3A FILE_MODIFIED::');
    expect(readFileSync(summary, 'utf8')).toContain('## ⚰ Dependency Guard: ☠ MONSTER');

    const json = capture({ result: r, env: { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary } });
    await main(['--json'], json.io);
    expect(JSON.parse(json.out())).toEqual(r);
    expect(readFileSync(summary, 'utf8').match(/## ⚰ Dependency Guard/g)).toHaveLength(2);
  });

  // UX-04
  it('refuses --only names that match no installed package, with a hint', async () => {
    // The hint comes from the lockfile's names.
    writeFileSync(path.join(work, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/is-number': { version: '6.0.0' }, 'node_modules/gone': { version: '1.0.0' } } }));
    const known = { ...result([patient('is-number', 'ALIVE')], false, [{ id: 'node_modules/gone', name: 'gone', version: '1.0.0', reason: 'missing' }]), root: work, lockfile: path.join(work, 'package-lock.json') };
    const typo = capture({ result: { ...known, patients: [] } });
    expect(await main(['--only', 'is-numbr', '--strict'], typo.io)).toBe(2);
    expect(typo.out()).toBe('');
    expect(typo.err()).toBe('depguard: --only is-numbr matched no installed package (did you mean is-number?)\n');
    const versioned = capture({ result: { ...known, patients: [] } });
    expect(await main(['--only', 'is-number@6.0.0'], versioned.io)).toBe(2);
    expect(versioned.err()).toContain('--only takes package names without a version: try is-number');
    const absent = capture({ result: { ...known, patients: [] } });
    expect(await main(['--only', 'gone'], absent.io)).toBe(2);
    expect(absent.err()).toContain('gone is in the lockfile but not installed (missing); run npm ci first');
    const partly = capture({ result: known });
    expect(await main(['--only', 'is-number,zzzzzzzz'], partly.io)).toBe(2);
    expect(partly.err()).toBe('depguard: --only zzzzzzzz matched no installed package\n');
    expect(await main(['--only', 'is-number'], capture({ result: known }).io)).toBe(0);
  });

  it('reports an unexpected failure with exit 2 in one line (stack only with DEPGUARD_DEBUG)', async () => {
    const boom = async (): Promise<ScanResult> => {
      throw new Error('kaboom\nsecond line');
    };
    const quiet = capture({ scan: boom });
    expect(await main(['--verbose'], quiet.io)).toBe(2);
    expect(quiet.err()).toBe('depguard: unexpected error: kaboom\n');
    const loud = capture({ scan: boom, env: { DEPGUARD_DEBUG: '1' } });
    await main([], loud.io);
    expect(loud.err()).toContain('at ');
  });

  // UX-19
  it('annotates an exit-2 failure once in GitHub Actions', async () => {
    const c = capture({ env: { GITHUB_ACTIONS: 'true' } });
    c.io.locate = () => {
      throw new GateError('/x does not exist');
    };
    expect(await main([], c.io)).toBe(2);
    expect(c.err()).toBe('depguard: /x does not exist\n');
    expect(c.out()).toBe('::error title=Dependency Guard::/x does not exist\n');
    const usage = capture({ env: { GITHUB_ACTIONS: 'true' } });
    expect(await main(['--bogus'], usage.io)).toBe(2);
    expect(usage.out()).toBe('::error title=Dependency Guard::unknown option --bogus (run depguard --help)\n');
    const json = capture({ env: { GITHUB_ACTIONS: 'true' } });
    await main(['--json', '--bogus'], json.io);
    expect(json.out()).toBe('');
  });

  // UX-15
  it('refuses a --cache directory that does not exist', async () => {
    const c = capture({ result: result([patient('a', 'ALIVE')]) });
    expect(await main(['--cache', path.join(work, 'nope')], c.io)).toBe(2);
    expect(c.err()).toBe(`depguard: --cache ${path.join(work, 'nope')} does not exist (pass the npm cache root, the folder that holds _cacache)\n`);
    expect(c.calls).toEqual([]);
  });

  // UX-20
  it('writes the JSON report with --report, next to the usual output', async () => {
    const r = result([patient('u', 'UNKNOWN')]);
    const c = capture({ result: r });
    expect(await main(['--report', 'r.json'], { ...c.io, cwd: work })).toBe(3);
    expect(JSON.parse(readFileSync(path.join(work, 'r.json'), 'utf8'))).toEqual({ ...r, verdict: 'UNKNOWN' });
    expect(c.out()).toContain('VERDICT ? UNKNOWN');
    const bad = capture({ result: r });
    expect(await main(['--report', path.join(work, 'no', 'such', 'r.json')], bad.io)).toBe(2);
    expect(bad.err()).toMatch(/^depguard: could not write the --report file .*r\.json: the folder .*no[\\/]such does not exist\n$/);
    expect(bad.err()).not.toContain('.tmp');
  });

  // UX-17
  it('relativises annotation paths when the workspace is reached through a symlink', async () => {
    const real = path.join(work, 'real');
    mkdirSync(path.join(real, 'app'), { recursive: true });
    const link = path.join(work, 'link');
    symlinkSync(real, link);
    const r = { ...result([patient('m', 'MONSTER')]), root: path.join(real, 'app') };
    const c = capture({ result: r, env: { GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: link } });
    expect(await main([], c.io)).toBe(1);
    expect(c.out()).toContain('::error file=app/node_modules/m/index.js,');
  });
});

// ───────────────────────────── hostile output (security) ─────────────────────────────

describe('main: untrusted text in CI', () => {
  const hostile = (): ScanResult => {
    const m = patient('m', 'MONSTER');
    return result([{ ...m, name: '::stop-commands::tok' }, patient('a', 'ALIVE')], false, [{ id: 'node_modules/x', name: '::add-mask::MONSTER', version: '1.0.0\r##[add-mask]MONSTER', reason: 'missing' }]);
  };

  // DG-SEC-03
  it('prints the report between ::stop-commands::<token> and ::<token>::, then the annotations', async () => {
    const c = capture({ result: hostile(), env: { GITHUB_ACTIONS: 'true' } });
    expect(await main([], c.io)).toBe(1);
    const lines = c.out().split('\n');
    const start = /^::stop-commands::([0-9a-f]{32})$/.exec(lines[0] ?? '');
    expect(start).not.toBeNull();
    const end = lines.indexOf(`::${start![1]}::`);
    expect(end).toBeGreaterThan(1);
    expect(lines.slice(end + 1).filter((l) => l !== '').every((l) => /^::(error|warning) /.test(l))).toBe(true);
    // Inside the window too, no line could start a command or a legacy ##[command].
    for (const line of lines.slice(1, end)) {
      expect(line.trimStart().startsWith('::')).toBe(false);
      expect(line).not.toContain('##[');
    }
    const other = capture({ result: hostile(), env: { GITHUB_ACTIONS: 'true' } });
    await main([], other.io);
    expect(other.out().split('\n')[0]).not.toBe(lines[0]);
  });

  it('keeps --json free of ##[ and raw format characters, and still exact', async () => {
    const r = hostile();
    r.patients[1] = { ...r.patients[1]!, name: 'a\u202e\u0085b' };
    const c = capture({ result: r, env: { GITHUB_ACTIONS: 'true' } });
    await main(['--json'], c.io);
    expect(c.out()).not.toMatch(/##\[|[\u0085\u202e]/);
    expect(c.out()).not.toContain('stop-commands::tok\n');
    expect(JSON.parse(c.out())).toEqual(r);
    expect(safeJson({ a: '##[x]\u2028' })).toBe('{\n  "a": "##\\u005bx]\\u2028"\n}');
  });

  // DG-SEC-01
  it('refuses to scan the tree that node, the CLI or a node on $PATH comes from', async () => {
    const base = { execPath: '/usr/bin/node', self: '/opt/depguard/dist/gate.js', pathEnv: '' };
    const mine = capture({ result: result([patient('a', 'ALIVE')]) });
    expect(await main([], { ...mine.io, launcher: { ...base, self: '/work/node_modules/dependency-guard/dist/gate.js' } })).toBe(2);
    expect(mine.err()).toMatch(/^depguard: refusing to run: Dependency Guard itself \(\/work\/node_modules\/dependency-guard\/dist\/gate.js\) lives in \/work\/node_modules, the tree under examination/);
    expect(mine.err()).toContain(`npx --yes dependency-guard@${VERSION} scan /work`);
    expect(mine.calls).toEqual([]);
    const node = capture({ result: result([patient('a', 'ALIVE')]) });
    expect(await main([], { ...node.io, launcher: { ...base, execPath: '/work/node_modules/node/bin/node' } })).toBe(2);
    expect(node.err()).toMatch(/^depguard: refusing to run: node /);
    expect(await main([], { ...capture({ result: result([patient('a', 'ALIVE')]) }).io, launcher: base })).toBe(0);
  });

  it('refuses when $PATH holds a node from the project, as npx run inside it would', async () => {
    const root = await makeTempDir('depguard-cli-path-');
    try {
      writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }));
      const bin = path.join(root, 'node_modules', '.bin');
      mkdirSync(bin, { recursive: true });
      const c = capture({ cwd: root });
      delete c.io.scan;
      delete c.io.locate;
      const launcher = { execPath: process.execPath, self: '/opt/depguard/dist/gate.js', pathEnv: [bin, '/usr/bin'].join(path.delimiter) };
      expect(await main(['--offline'], { ...c.io, launcher })).toBe(0);
      writeFileSync(path.join(bin, 'node'), '#!/bin/sh\n');
      chmodSync(path.join(bin, 'node'), 0o755);
      const hijacked = capture({ cwd: root });
      delete hijacked.io.scan;
      delete hijacked.io.locate;
      expect(await main(['--offline'], { ...hijacked.io, launcher })).toBe(2);
      expect(hijacked.err()).toContain(`refusing to run: $PATH holds ${path.join(bin, 'node')}`);
    } finally {
      await removeDir(root);
    }
  });
});

// ───────────────────────────── finding the project (real files) ─────────────────────────────

describe('main: which project', () => {
  let work: string;
  beforeEach(async () => {
    work = await makeTempDir('depguard-cli-root-');
    writeFileSync(path.join(work, 'package-lock.json'), JSON.stringify({ name: 'p', lockfileVersion: 3, packages: { '': { name: 'p' } } }));
    writeFileSync(path.join(work, 'package.json'), '{"name":"p"}');
  });
  afterEach(async () => {
    await removeDir(work);
  });

  function real(cwd: string): Captured {
    const c = capture({ cwd });
    delete c.io.scan;
    delete c.io.locate;
    return c;
  }

  // UX-09
  it('walks up from a subdirectory to the nearest lockfile and says so', async () => {
    const deep = path.join(work, 'src', 'deep');
    mkdirSync(deep, { recursive: true });
    const c = real(deep);
    expect(await main(['--offline'], c.io)).toBe(0);
    expect(c.err()).toBe(`depguard: no lockfile in ${deep}; scanning the project at ${work}\n`);
    expect(c.out()).toContain(`autopsy of ${work}\n`);
    expect(c.err() + c.out()).not.toContain('--package-lock-only');
  });

  // UX-14
  it('accepts the lockfile itself, and explains a missing path or a file in one line', async () => {
    const lock = real(work);
    expect(await main([path.join(work, 'package-lock.json'), '--offline'], lock.io)).toBe(0);
    expect(lock.out()).toContain(`autopsy of ${work}\n`);
    const missing = real(work);
    expect(await main(['nope'], missing.io)).toBe(2);
    expect(missing.err()).toBe(`depguard: ${path.join(work, 'nope')} does not exist\n`);
    const file = real(work);
    expect(await main(['package.json'], file.io)).toBe(2);
    expect(file.err()).toBe(`depguard: ${path.join(work, 'package.json')} is a file, not a directory: pass the project directory (or its package-lock.json)\n`);
  });
});

// ───────────────────────────── the process guard ─────────────────────────────

describe('guardProcess', () => {
  function fakeProcess(): { proc: EventEmitter & { stdout: EventEmitter; stderr: EventEmitter & { write(c: string): boolean }; exit(code: number): void }; exits: number[]; err: string[] } {
    const exits: number[] = [];
    const err: string[] = [];
    const stderr = Object.assign(new EventEmitter(), { write: (c: string) => (err.push(c), true) });
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr, exit: (code: number) => void exits.push(code) });
    return { proc, exits, err };
  }

  it('says whether the run was decided: settled, or ended by the guard itself (never the drained-loop message twice)', () => {
    const settled = fakeProcess();
    const a = guardProcess(settled.proc);
    expect(a.decided).toBe(false);
    a.settle(0);
    expect(a.decided).toBe(true);
    const crashed = fakeProcess();
    const b = guardProcess(crashed.proc);
    crashed.proc.emit('uncaughtException', new Error('boom'));
    expect(crashed.exits).toEqual([2]);
    expect(b.decided).toBe(true);
  });

  // UX-07
  it('exits quietly with the verdict code when the reader goes away', () => {
    const early = fakeProcess();
    const guard = guardProcess(early.proc);
    early.proc.stdout.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    early.proc.stdout.emit('error', Object.assign(new Error('destroyed'), { code: 'ERR_STREAM_DESTROYED' }));
    expect(early.exits).toEqual([]);
    guard.settle(1);
    expect(early.exits).toEqual([1]);
    expect(early.err).toEqual([]);

    const late = fakeProcess();
    guardProcess(late.proc).settle(0);
    late.proc.stdout.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    expect(late.exits).toEqual([0]);
  });

  it('turns other write failures and crashes into one line and exit 2', () => {
    const full = fakeProcess();
    guardProcess(full.proc);
    full.proc.stdout.emit('error', Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
    expect(full.exits).toEqual([2]);
    expect(full.err).toEqual(['depguard: cannot write to stdout: ENOSPC: no space left on device, write\n']);
    const crash = fakeProcess();
    guardProcess(crash.proc);
    crash.proc.emit('uncaughtException', new Error('boom'));
    expect(crash.err).toEqual(['depguard: unexpected error: boom\n']);
    expect(crash.exits).toEqual([2]);
  });
});

// ───────────────────────────── shipping ─────────────────────────────

describe('what ships', () => {
  // UX-20
  it('the action declares and writes its outputs', () => {
    const action = readFileSync(path.join(REPO, 'action.yml'), 'utf8');
    for (const name of ['verdict', 'monster', 'alive', 'unknown', 'report']) {
      expect(action).toMatch(new RegExp(`\\n  ${name}:\\n    description: .+\\n    value: \\$\\{\\{ steps\\.autopsy\\.outputs\\.${name} \\}\\}`));
    }
    expect(action).toContain('id: autopsy');
    expect(action).toContain('--report "$report"');
    expect(action).toContain('process.env.GITHUB_OUTPUT');
  });

  it('the action reports verdict=ERROR on exit 2, even when a report is on disk', async () => {
    const action = readFileSync(path.join(REPO, 'action.yml'), 'utf8');
    const script = /clean "\$NODE" -e '\n([\s\S]*?)\n {8}' "\$report" "\$sarif" "\$code"/.exec(action)?.[1];
    expect(script).toBeDefined();
    const dir = await makeTempDir();
    try {
      const report = path.join(dir, 'report.json');
      writeFileSync(report, JSON.stringify({ verdict: 'ALIVE', summary: { monster: 0, alive: 3, unknown: 0 } }));
      const outputs = (code: string): string => {
        const out = path.join(dir, `out-${code}`);
        writeFileSync(out, '');
        execFileSync(process.execPath, ['-e', script as string, report, '', code], { env: { ...process.env, GITHUB_OUTPUT: out } });
        return readFileSync(out, 'utf8');
      };
      expect(outputs('0')).toContain('verdict=ALIVE');
      expect(outputs('2')).toContain('verdict=ERROR');
      expect(outputs('2')).toContain('report=\n');
      // Killed by a signal or out of memory after the report was written: still not a verdict.
      for (const code of ['130', '134', '137', '143']) expect(outputs(code)).toContain('verdict=ERROR');
      expect(outputs('3')).toContain('verdict=ALIVE');
    } finally {
      await removeDir(dir);
    }
  });

  // UX-08
  it('packs LICENSE, and the site build refuses a tarball without it', () => {
    const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: path.join(REPO, 'cli'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) as { files: { path: string }[] }[];
    expect(packed[0]?.files.map((f) => f.path)).toContain('LICENSE');
    expect(readFileSync(path.join(REPO, 'web/scripts/pack-cli.mjs'), 'utf8')).toMatch(/const REQUIRED = \[[^\]]*'package\/LICENSE'/);
  });

  // UX-26
  it('loads the organ steering for organ tests', () => {
    const steering = readFileSync(path.join(REPO, '.kiro/steering/crew-organs.md'), 'utf8');
    const patterns = JSON.parse(/^fileMatchPattern: (\[.*\])$/m.exec(steering)?.[1] ?? '[]') as string[];
    for (const file of ['cli/test/crew/byte-diff.test.ts', 'cli/src/crew/byte-diff.ts', 'cli/src/verdict.ts']) {
      expect(patterns.some((p) => path.matchesGlob(file, p))).toBe(true);
    }
  });
});
