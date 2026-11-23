import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { colorEnabled, createStyle, stripAnsi, truncate, visibleWidth } from '../src/render/ansi.js';
import { createLiveView, progressBar } from '../src/render/live.js';
import { ALIVE_LIST_LIMIT, clean, formatPatient, formatReport, formatVerdict, nextStep } from '../src/render/report.js';
import type { Finding, OrganReport, PatientResult, ScanEvent, ScanResult } from '../src/types.js';
import { overallVerdict, summarize } from '../src/verdict.js';

// ───────────────────────────── fixtures ─────────────────────────────

const plain = { style: createStyle(false) };

function organ(organ: OrganReport['organ'], vote: OrganReport['vote'], summary: string, findings: Finding[] = []): OrganReport {
  return { organ, vote, summary, findings };
}

function aliveOrgans(): OrganReport[] {
  return [
    organ('byte-diff', 'alive', 'all 4 files match the true body'),
    organ('script-sniffer', 'alive', 'no install scripts stitched in'),
    organ('provenance', 'alive', 'registry signature verified', [
      { organ: 'provenance', severity: 'info', code: 'SIGNATURE_VERIFIED', message: 'registry signature verified for x', detail: 'signed message: x' },
    ]),
    organ('graph-drift', 'alive', 'matches the ledger'),
  ];
}

const isOdd: PatientResult = {
  id: 'node_modules/is-odd',
  name: 'is-odd',
  version: '3.0.1',
  verdict: 'MONSTER',
  bodySource: 'cache',
  organs: [
    organ('byte-diff', 'monster', 'index.js altered after publication (+1 −0)', [
      { organ: 'byte-diff', severity: 'critical', code: 'FILE_MODIFIED', message: 'index.js altered after publication (+1 −0)', file: 'index.js', detail: '+ // MALICIOUS: steal env' },
    ]),
    organ('script-sniffer', 'alive', 'no install scripts stitched in'),
    organ('provenance', 'alive', 'registry signature verified'),
    organ('graph-drift', 'alive', 'matches the ledger'),
  ],
};

function alive(name: string, version = '1.0.0', id = `node_modules/${name}`): PatientResult {
  return { id, name, version, verdict: 'ALIVE', bodySource: 'cache', organs: aliveOrgans() };
}

function result(patients: PatientResult[], over: Partial<ScanResult> = {}): ScanResult {
  const strict = false;
  return {
    tool: { name: 'dependency-guard', version: '0.1.0' },
    root: '/tmp/depguard-demo',
    lockfile: '/tmp/depguard-demo/package-lock.json',
    lockfileVersion: 3,
    offline: false,
    verdict: overallVerdict(patients, strict),
    summary: summarize(patients, 420),
    patients,
    absent: [],
    ...over,
  };
}

// ───────────────────────────── ansi ─────────────────────────────

describe('ansi', () => {
  it('styles only when enabled', () => {
    expect(createStyle(false).red('x')).toBe('x');
    expect(createStyle(true).red('x')).toBe('\x1b[31mx\x1b[39m');
    expect(stripAnsi(createStyle(true).bold(createStyle(true).green('ok')))).toBe('ok');
  });

  it('decides colour from the flag, NO_COLOR, FORCE_COLOR, TERM and the TTY', () => {
    const tty = { isTTY: true };
    const pipe = { isTTY: false };
    expect(colorEnabled(tty, undefined, {})).toBe(true);
    expect(colorEnabled(pipe, undefined, {})).toBe(false);
    expect(colorEnabled(tty, false, {})).toBe(false);
    expect(colorEnabled(tty, undefined, { NO_COLOR: '1' })).toBe(false);
    expect(colorEnabled(tty, undefined, { NO_COLOR: '' })).toBe(true);
    expect(colorEnabled(pipe, undefined, { FORCE_COLOR: '1' })).toBe(true);
    expect(colorEnabled(tty, undefined, { FORCE_COLOR: '0' })).toBe(false);
    expect(colorEnabled(tty, undefined, { TERM: 'dumb' })).toBe(false);
    expect(colorEnabled(pipe, false, { FORCE_COLOR: '1' })).toBe(false);
  });

  it('measures and truncates by terminal cells', () => {
    expect(visibleWidth('\x1b[31m☠ MONSTER\x1b[39m')).toBe(9);
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 4)).toBe('abc');
  });
});

// ───────────────────────────── report ─────────────────────────────

describe('formatReport', () => {
  it('prints exactly the report format of the design', () => {
    const r = result([isOdd, alive('is-number', '6.0.0')]);
    expect(formatReport(r, plain)).toBe(
      [
        '⚰  Dependency Guard 0.1.0 · autopsy of /tmp/depguard-demo',
        '   ledger package-lock.json (v3) · 2 bodies · online',
        '',
        '☠ MONSTER  is-odd@3.0.1  node_modules/is-odd',
        '   ✗ byte-diff       index.js altered after publication (+1 −0)',
        '       ✗ FILE_MODIFIED index.js altered after publication (+1 −0)',
        '         + // MALICIOUS: steal env',
        '   ✓ script-sniffer  no install scripts stitched in',
        '   ✓ provenance      registry signature verified',
        '   ✓ graph-drift     matches the ledger',
        '',
        '✓ ALIVE    is-number@6.0.0  node_modules/is-number',
        '',
        '────────────────────────────────────────────────────────',
        'VERDICT ☠ MONSTER · 1 monster · 1 alive · 0 unknown · 2 examined in 0.42s',
        'Something was stitched into node_modules after publication. Reinstall with `npm ci` and find out how it got there.',
        '',
      ].join('\n'),
    );
  });

  it('lists ALIVE bodies only up to the limit, unless --all, but always lists scarred ones', () => {
    const many = Array.from({ length: ALIVE_LIST_LIMIT + 1 }, (_, i) => alive(`p${String(i).padStart(3, '0')}`));
    const scarred = alive('scarred');
    scarred.organs[0] = organ('byte-diff', 'alive', '2 published files missing from disk', [
      { organ: 'byte-diff', severity: 'warn', code: 'FILE_MISSING', message: '2 published files missing from disk', detail: 'a.js\nb.js' },
    ]);
    const r = result([...many, scarred]);
    const text = formatReport(r, plain);
    expect(text).not.toContain('p000@');
    expect(text).toContain('✓ ALIVE    scarred@1.0.0  node_modules/scarred  ~ 2 published files missing from disk');
    expect(text).toContain(`✓ ${ALIVE_LIST_LIMIT + 1} more ALIVE bodies, unscarred and not listed (--all lists them)`);
    const all = formatReport(r, { ...plain, all: true });
    expect(all).toContain('✓ ALIVE    p000@1.0.0  node_modules/p000');
    expect(all).not.toContain('unscarred and not listed');
  });

  it('shows info findings only with --verbose', () => {
    const r = result([alive('a')]);
    expect(formatReport(r, plain)).not.toContain('SIGNATURE_VERIFIED');
    const verbose = formatReport(r, { ...plain, verbose: true });
    expect(verbose).toContain('       i SIGNATURE_VERIFIED registry signature verified for x');
    expect(verbose).toContain('         signed message: x');
  });

  it('blocks an UNKNOWN body with the reanimation failure', () => {
    const unknown: PatientResult = {
      id: 'node_modules/cold',
      name: 'cold',
      version: '1.0.0',
      verdict: 'UNKNOWN',
      reanimationError: { reason: 'OFFLINE_CACHE_MISS', message: 'The npm cache does not hold a verified tarball for cold@1.0.0, and --offline forbids downloading it.' },
      organs: [organ('byte-diff', 'abstain', 'no true body: offline, and the npm cache does not hold the tarball'), organ('graph-drift', 'alive', 'matches the ledger')],
    };
    const text = formatPatient(unknown, plain);
    expect(text.split('\n')).toEqual([
      '? UNKNOWN  cold@1.0.0  node_modules/cold',
      '   ↳ OFFLINE_CACHE_MISS: The npm cache does not hold a verified tarball for cold@1.0.0, and --offline forbids downloading it.',
      '   · byte-diff       no true body: offline, and the npm cache does not hold the tarball',
      '   ✓ graph-drift     matches the ledger',
    ]);
    const r = result([unknown, alive('a')]);
    expect(nextStep(r)).toMatch(/^No monsters, but 1 body could not be reanimated/);
    expect(nextStep(result([unknown], { verdict: 'UNKNOWN' }))).toBe('Some bodies could not be reanimated; run online or warm the npm cache (npm ci) and retry.');
    const unreadable: PatientResult = { ...unknown, id: 'node_modules/linked', reanimationError: undefined } as PatientResult;
    delete unreadable.reanimationError;
    expect(nextStep(result([unreadable, alive('a')]))).toBe('No monsters, but 1 body could not be verified (UNKNOWN above); pass --strict to fail on them.');
    expect(nextStep(result([unreadable], { verdict: 'UNKNOWN' }))).toBe('Some bodies could not be verified; read the UNKNOWN blocks above.');
  });

  it('caps evidence at 12 lines', () => {
    const detail = Array.from({ length: 20 }, (_, i) => `+ line ${i}`).join('\n');
    const p: PatientResult = { ...isOdd, organs: [organ('byte-diff', 'monster', 's', [{ organ: 'byte-diff', severity: 'critical', code: 'FILE_ADDED', message: 'm', detail }])] };
    const text = formatPatient(p, plain);
    expect(text).toContain('+ line 11');
    expect(text).not.toContain('+ line 12');
    expect(text).toContain('         … 8 more lines');
  });

  it('lists ledger packages missing from disk, and npm-skipped ones only with --verbose', () => {
    const r = result([alive('a')], {
      absent: [
        { id: 'node_modules/gone', name: 'gone', version: '1.0.0', reason: 'missing' },
        { id: 'node_modules/fsevents', name: 'fsevents', version: '2.3.3', reason: 'optional' },
      ],
    });
    const text = formatReport(r, plain);
    expect(text).toContain('~ 1 ledger package not installed (in the lockfile, absent from disk):\n     gone@1.0.0  node_modules/gone');
    expect(text).not.toContain('fsevents');
    expect(formatReport(r, { ...plain, verbose: true })).toContain('· 1 optional/dev/peer package not installed, as npm intended');
  });

  it('escapes terminal control bytes that come from disk', () => {
    const evil = alive('\x1b[2Jevil', '1.0.0\x07', 'node_modules/evil');
    const text = formatReport(result([evil]), { style: createStyle(true) });
    expect(stripAnsi(text)).toContain('\\x1b[2Jevil@1.0.0\\x07');
    expect(clean('a\nb\tc')).toBe('a\\x0ab\\x09c');
  });

  it('says what to do when nothing was examined', () => {
    expect(formatVerdict(result([]), plain)).toContain('VERDICT ✓ ALIVE · 0 monster · 0 alive · 0 unknown · 0 examined in 0.42s');
    expect(nextStep(result([]))).toMatch(/No installed packages/);
  });
});

// ───────────────────────────── live view ─────────────────────────────

/** A minimal terminal: understands newlines, cursor-up and erase-down; drops colours and cursor visibility. */
class VirtualTerminal {
  lines: string[] = [''];
  row = 0;
  maxRegion = 0;
  write(chunk: string): boolean {
    const tokens = chunk.split(/(\x1b\[[0-9;?]*[A-Za-z]|\n)/);
    for (const t of tokens) {
      if (t === '') continue;
      if (t === '\n') {
        this.row++;
        if (this.lines.length <= this.row) this.lines.push('');
        continue;
      }
      const csi = /^\x1b\[([0-9;?]*)([A-Za-z])$/.exec(t);
      if (csi) {
        const [, arg, cmd] = csi;
        if (cmd === 'A') this.row = Math.max(0, this.row - Number(arg || 1));
        if (cmd === 'J') this.lines.length = this.row + 1, (this.lines[this.row] = '');
        continue;
      }
      this.lines[this.row] = (this.lines[this.row] ?? '') + t;
    }
    return true;
  }
  screen(): string {
    return this.lines.join('\n');
  }
}

function events(patients: PatientResult[]): ScanEvent[] {
  const out: ScanEvent[] = [{ type: 'start', root: '/tmp/depguard-demo', lockfile: '/tmp/depguard-demo/package-lock.json', total: patients.length }];
  for (const p of patients) {
    out.push({ type: 'patient-start', id: p.id, name: p.name, version: p.version });
    for (const report of p.organs) out.push({ type: 'organ-done', id: p.id, report });
    out.push({ type: 'patient-done', result: p });
  }
  out.push({ type: 'done', result: result(patients) });
  return out;
}

describe('createLiveView', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('prints finished blocks above the region and leaves nothing behind after stop', () => {
    const term = new VirtualTerminal();
    const view = createLiveView(term, { ...plain, version: '0.1.0', offline: false });
    for (const e of events([isOdd, alive('is-number', '6.0.0')])) view.onEvent(e);
    view.stop();
    expect(term.screen()).toBe(
      [
        '⚰  Dependency Guard 0.1.0 · autopsy of /tmp/depguard-demo',
        '   ledger package-lock.json · 2 bodies · online',
        '',
        formatPatient(isOdd, plain),
        '',
        '✓ ALIVE    is-number@6.0.0  node_modules/is-number',
        '',
        '',
      ].join('\n'),
    );
  });

  it('hides the cursor while drawing and shows it again on stop; silent afterwards', () => {
    const chunks: string[] = [];
    const view = createLiveView({ write: (c) => (chunks.push(c), true), columns: 80 }, { ...plain, version: '0.1.0', offline: true });
    view.onEvent(events([alive('a')])[0]!);
    expect(chunks.join('')).toContain('\x1b[?25l');
    expect(chunks.join('')).toContain('offline (npm cache only)');
    view.stop();
    expect(chunks.at(-1)).toContain('\x1b[?25h');
    const count = chunks.length;
    view.onEvent({ type: 'patient-start', id: 'x', name: 'x', version: '1' });
    vi.advanceTimersByTime(1000);
    view.stop();
    expect(chunks.length).toBe(count);
  });

  it('throttles redraws: a burst of organ lights costs one redraw', () => {
    const chunks: string[] = [];
    const view = createLiveView({ write: (c) => (chunks.push(c), true), columns: 100 }, { ...plain, version: '0.1.0', offline: false });
    const all = Array.from({ length: 300 }, (_, i) => alive(`pkg-${i}`));
    view.onEvent({ type: 'start', root: '/r', lockfile: '/r/package-lock.json', total: 1000 });
    const before = chunks.length;
    for (const p of all) {
      view.onEvent({ type: 'patient-start', id: p.id, name: p.name, version: p.version });
      for (const report of p.organs) view.onEvent({ type: 'organ-done', id: p.id, report });
    }
    expect(chunks.length).toBe(before);
    vi.advanceTimersByTime(50);
    expect(chunks.length).toBe(before + 1);
    view.stop();
  });

  it('keeps the region within 8 lines and every line within the terminal width', () => {
    const term = new VirtualTerminal();
    const view = createLiveView(Object.assign(term, { columns: 50 }), { ...plain, version: '0.1.0', offline: false });
    view.onEvent({ type: 'start', root: '/r', lockfile: '/r/package-lock.json', total: 1200 });
    for (let i = 0; i < 20; i++) view.onEvent({ type: 'patient-start', id: `node_modules/p${i}`, name: `@some-scope/a-very-long-package-name-${i}`, version: '12.345.678-beta.9' });
    vi.advanceTimersByTime(50);
    const region = term.lines.slice(3).filter((l) => l !== '');
    expect(region.length).toBeLessThanOrEqual(8);
    expect(region.at(-1)).toBe('  … and 14 more on the table');
    for (const line of region) expect(visibleWidth(line)).toBeLessThan(50);
    view.stop();
  });

  it('draws a progress bar', () => {
    expect(progressBar(0, 10, 10)).toBe('▱▱▱▱▱▱▱▱▱▱');
    expect(progressBar(5, 10, 10)).toBe('▰▰▰▰▰▱▱▱▱▱');
    expect(progressBar(0, 0, 4)).toBe('▰▰▰▰');
  });
});
