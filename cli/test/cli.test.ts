import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main, parseCli, USAGE, UsageError } from '../src/cli.js';
import type { CliIo } from '../src/cli.js';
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

function result(patients: PatientResult[], strict = false): ScanResult {
  return {
    tool: { name: 'dependency-guard', version: VERSION },
    root: '/work/app',
    lockfile: '/work/app/package-lock.json',
    lockfileVersion: 3,
    offline: false,
    verdict: overallVerdict(patients, strict),
    summary: summarize(patients, 1500),
    patients,
    absent: [],
  };
}

// ───────────────────────────── parseCli ─────────────────────────────

describe('parseCli', () => {
  it('defaults to a scan of "."', () => {
    expect(parseCli([])).toEqual({ command: 'scan', dir: '.', offline: false, strict: false, json: false, all: false, verbose: false, only: [] });
  });

  it('accepts `scan [dir]`, a bare dir, and every flag', () => {
    expect(parseCli(['scan', 'app']).dir).toBe('app');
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

  it('exits 2 with usage on stderr for an unknown flag', async () => {
    const c = capture();
    expect(await main(['--frobnicate'], c.io)).toBe(2);
    expect(c.out()).toBe('');
    expect(c.err()).toMatch(/^depguard: Unknown option '--frobnicate'/);
    expect(c.err()).toContain(USAGE);
  });

  it('exits 2 with the ledger error when there is no lockfile (real scan)', async () => {
    const c = capture({ cwd: work, scan: undefined });
    delete c.io.scan;
    expect(await main(['--offline'], c.io)).toBe(2);
    expect(c.out()).toBe('');
    expect(c.err()).toContain(`depguard: No package-lock.json or npm-shrinkwrap.json in ${work}`);
  });

  it('forwards options to the scan, resolving paths against the working directory', async () => {
    const c = capture({ result: result([patient('a', 'ALIVE')]) });
    await main(['scan', 'app', '--offline', '--strict', '--only', 'a', '--concurrency', '3', '--registry', 'https://r.example', '--cache', '../cache'], c.io);
    expect(c.calls).toEqual([
      { dir: path.resolve('/work', 'app'), offline: true, strict: true, only: ['a'], concurrency: 3, registry: 'https://r.example', cache: path.resolve('/work', '../cache') },
    ]);
  });

  it('exits 0 when ALIVE, 1 on a MONSTER, 3 when strict and UNKNOWN', async () => {
    expect(await main([], capture({ result: result([patient('a', 'ALIVE')]) }).io)).toBe(0);
    expect(await main([], capture({ result: result([patient('a', 'ALIVE'), patient('m', 'MONSTER')]) }).io)).toBe(1);
    expect(await main(['--strict'], capture({ result: result([patient('u', 'UNKNOWN')], true) }).io)).toBe(3);
    expect(await main([], capture({ result: result([patient('u', 'UNKNOWN')]) }).io)).toBe(0);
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

  it('warns on stderr when --only matched nothing', async () => {
    const c = capture({ result: result([]) });
    expect(await main(['--only', 'ghost'], c.io)).toBe(0);
    expect(c.err()).toBe('depguard: --only ghost matched no installed package\n');
  });

  it('reports an unexpected failure with exit 2 (stack only with --verbose)', async () => {
    const boom = async (): Promise<ScanResult> => {
      throw new Error('kaboom');
    };
    const quiet = capture({ scan: boom });
    expect(await main([], quiet.io)).toBe(2);
    expect(quiet.err()).toBe('depguard: unexpected error: kaboom\n');
    const loud = capture({ scan: boom });
    await main(['--verbose'], loud.io);
    expect(loud.err()).toContain('at ');
  });
});
