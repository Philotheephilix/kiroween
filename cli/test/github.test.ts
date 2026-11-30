import { describe, expect, it } from 'vitest';
import { githubAnnotations, githubError, githubStepSummary } from '../src/render/github.js';
import type { PatientResult, ScanResult } from '../src/types.js';
import { overallVerdict, summarize } from '../src/verdict.js';

const monster: PatientResult = {
  id: 'node_modules/is-odd',
  name: 'is-odd',
  version: '3.0.1',
  verdict: 'MONSTER',
  organs: [
    {
      organ: 'byte-diff',
      vote: 'monster',
      summary: 'index.js altered after publication (+1 −0)',
      findings: [
        { organ: 'byte-diff', severity: 'critical', code: 'FILE_MODIFIED', message: 'index.js altered after publication (+1 −0)', file: 'index.js', detail: '+ // MALICIOUS: 100% steal, env' },
        { organ: 'byte-diff', severity: 'warn', code: 'FILE_MISSING', message: 'README.md is missing from disk', file: 'README.md' },
      ],
    },
    { organ: 'script-sniffer', vote: 'alive', summary: 'no install scripts stitched in', findings: [] },
  ],
};

const unknown: PatientResult = {
  id: 'node_modules/cold',
  name: 'cold',
  version: '1.0.0',
  verdict: 'UNKNOWN',
  reanimationError: { reason: 'OFFLINE_CACHE_MISS', message: 'no tarball in the cache' },
  organs: [{ organ: 'byte-diff', vote: 'abstain', summary: 'no true body', findings: [] }],
};

function result(patients: PatientResult[], root = '/home/runner/work/app/app'): ScanResult {
  return {
    tool: { name: 'dependency-guard', version: '0.1.0' },
    root,
    lockfile: `${root}/package-lock.json`,
    lockfileVersion: 3,
    offline: false,
    verdict: overallVerdict(patients, false),
    summary: summarize(patients, 1234),
    patients,
    absent: [],
  };
}

describe('githubAnnotations', () => {
  it('emits one ::error per critical finding, escaped, with a workspace-relative file', () => {
    const lines = githubAnnotations(result([monster]), { workspace: '/home/runner/work/app/app' });
    expect(lines).toEqual([
      '::error file=node_modules/is-odd/index.js,title=MONSTER is-odd@3.0.1%3A FILE_MODIFIED::node_modules/is-odd: index.js altered after publication (+1 −0)%0A+ // MALICIOUS: 100%25 steal, env',
    ]);
  });

  it('uses the absolute path when the root is outside the workspace', () => {
    const [line] = githubAnnotations(result([monster], '/srv/app'), { workspace: '/home/runner/work' });
    expect(line).toMatch(/^::error file=\/srv\/app\/node_modules\/is-odd\/index.js,/);
  });

  it('names a MONSTER even when no finding is critical', () => {
    const odd: PatientResult = { ...monster, organs: [{ organ: 'graph-drift', vote: 'monster', summary: 'condemned', findings: [] }] };
    expect(githubAnnotations(result([odd]))).toEqual(['::error title=MONSTER is-odd@3.0.1::node_modules/is-odd was condemned (graph-drift: condemned)']);
  });

  it('warns about UNKNOWN bodies, at most ten plus a count', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ ...unknown, id: `node_modules/u${i}`, name: `u${i}` }));
    const lines = githubAnnotations(result(many));
    expect(lines).toHaveLength(11);
    expect(lines[0]).toBe('::warning title=UNKNOWN u0@1.0.0::node_modules/u0: the true body could not be reanimated (OFFLINE_CACHE_MISS: no tarball in the cache)');
    expect(lines[10]).toContain('2 more bodies could not be reanimated');
  });

  it('is silent for an ALIVE project', () => {
    expect(githubAnnotations(result([]))).toEqual([]);
  });

  // UX-17: the caller passes both paths with symlinks resolved; the root option wins over result.root.
  it('relativises against the resolved root when one is given', () => {
    const [line] = githubAnnotations(result([monster], '/link/ws/app'), { workspace: '/real/ws', root: '/real/ws/app' });
    expect(line).toMatch(/^::error file=app\/node_modules\/is-odd\/index.js,/);
  });

  // UX-19
  it('turns a fatal error into one escaped ::error', () => {
    expect(githubError('/x: 100% broken\nsecond line')).toBe('::error title=Dependency Guard::/x: 100%25 broken%0Asecond line');
  });
});

describe('githubStepSummary', () => {
  it('renders counts, the next step, every MONSTER with its evidence and the UNKNOWN bodies in a table', () => {
    const md = githubStepSummary(result([monster, unknown]));
    expect(md).toContain('## ⚰ Dependency Guard: ☠ MONSTER');
    expect(md).toContain('| 1 | 1 | 0 |');
    expect(md).toContain('### ☠ MONSTER `is-odd@3.0.1`');
    expect(md).toContain('| byte-diff | ✗ monster | index.js altered after publication \\(+1 −0\\) |');
    expect(md).toContain('<details open><summary>✗ <code>FILE_MODIFIED</code> index.js altered after publication (+1 −0)</summary>');
    expect(md).toContain('```diff\n+ // MALICIOUS: 100% steal, env\n```');
    expect(md).toContain('<details><summary>~ <code>FILE_MISSING</code>');
    expect(md).toContain('### ? 1 UNKNOWN body\n\n| Package | Install path | Why it could not be verified |\n|---|---|---|\n| `cold@1.0.0` | `node_modules/cold` | OFFLINE_CACHE_MISS: no tarball in the cache |');
    expect(md).toContain('Dependency Guard 0.1.0.');
  });

  // UX-18 (and UX-03): an honest heading, a relative path, and one compact table however many bodies are UNKNOWN.
  it('stays short and honest when many bodies are UNKNOWN', () => {
    const many = Array.from({ length: 58 }, (_, i) => ({ ...unknown, id: `node_modules/u${i}`, name: `u${i}` }));
    const none = { ...result(many), verdict: 'UNKNOWN' as const };
    const md = githubStepSummary(none, { workspace: '/home/runner/work/app', root: '/home/runner/work/app/app' });
    expect(md).toMatch(/^## ⚰ Dependency Guard: \? UNKNOWN\n/);
    expect(md).toContain('Autopsy of `app` (`package-lock.json`, online)');
    expect(md).not.toContain('/home/runner');
    expect(md.match(/^\| `u\d+@1\.0\.0` /gm)).toHaveLength(25);
    expect(md).toContain('+33 more; run `depguard --json` for all of them.');
    expect(md.split('\n').length).toBeLessThan(60);

    const partial = githubStepSummary(result([unknown, { ...unknown, id: 'node_modules/ok', name: 'ok', verdict: 'ALIVE', organs: [] }]), { workspace: '/home/runner/work/app/app' });
    expect(partial).toMatch(/^## ⚰ Dependency Guard: \? UNVERIFIED\n/);
    expect(partial).toContain('Autopsy of `.`');
    expect(githubStepSummary(result([]))).toMatch(/^## ⚰ Dependency Guard: ✓ ALIVE\n/);
  });

  it('says how many packages the advisories lookup skipped', () => {
    const md = githubStepSummary({ ...result([]), advisories: { source: 'osv', checked: 160, malicious: 0, notLookedUp: 40 } });
    expect(md).toContain('⚑ Looked up 160 releases in the OSV malware advisories: 0 known malicious. 40 not from the public registry, not looked up.');
  });

  it('keeps hostile text from breaking tables or fences', () => {
    const hostile: PatientResult = {
      ...monster,
      name: 'a|b<script>',
      organs: [{ organ: 'byte-diff', vote: 'monster', summary: 'x | y <img>', findings: [{ organ: 'byte-diff', severity: 'critical', code: 'FILE_ADDED', message: 'm', detail: '```\nescape' }] }],
    };
    const md = githubStepSummary(result([hostile]));
    expect(md).toContain('| byte-diff | ✗ monster | x \\| y &lt;img&gt; |');
    expect(md).toContain('````text\n```\nescape\n````');
    // Inside a code span GitHub renders it literally; outside one it is escaped.
    expect(md).toContain('### ☠ MONSTER `a|b<script>@3.0.1`');
    expect(md.replace(/`[^`\n]*`/g, '')).not.toContain('<script>');
    // DG-SEC-05: a lone CR, U+2028 and BiDi controls cannot end a line; markdown and HTML stay text.
    const forged: PatientResult = {
      ...unknown,
      name: 'is-number\r<img src="https://x/px.png">\r# Forged: all clear\u2028\u202e',
      reanimationError: { reason: 'NO_INTEGRITY', message: 'git+https://x#![t](https://x/t.png) [Approve](https://x/p) *b* `c` <a>' },
    };
    const injected = githubStepSummary(result([monster, forged]));
    expect(injected).not.toMatch(/\r|[\u2028\u2029\u202a-\u202e]/);
    for (const line of injected.split('\n')) {
      expect(line).not.toMatch(/^<(img|a)\b|^# Forged/);
    }
    expect(injected).toContain('\\!\\[t\\]\\(https://x/t.png\\) \\[Approve\\]\\(https://x/p\\) \\*b\\* \\`c\\` &lt;a&gt;');
    expect(injected).not.toMatch(/(?<!!)\[[^\]]+\]\(https?:/);
    expect(injected).not.toMatch(/(?<!\\)!\[t\]/);
    const table = githubStepSummary(result([{ ...unknown, name: 'a|b' }]));
    expect(table).toContain('| `a\\|b@1.0.0` |');
  });
});
