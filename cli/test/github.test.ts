import { describe, expect, it } from 'vitest';
import { githubAnnotations, githubStepSummary } from '../src/render/github.js';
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
});

describe('githubStepSummary', () => {
  it('renders counts, the next step and every non-ALIVE body with its evidence', () => {
    const md = githubStepSummary(result([monster, unknown]));
    expect(md).toContain('## ⚰ Dependency Guard: ☠ MONSTER');
    expect(md).toContain('| 1 | 1 | 0 |');
    expect(md).toContain('### ☠ MONSTER `is-odd@3.0.1`');
    expect(md).toContain('| byte-diff | ✗ monster | index.js altered after publication (+1 −0) |');
    expect(md).toContain('<details open><summary>✗ <code>FILE_MODIFIED</code> index.js altered after publication (+1 −0)</summary>');
    expect(md).toContain('```diff\n+ // MALICIOUS: 100% steal, env\n```');
    expect(md).toContain('<details><summary>~ <code>FILE_MISSING</code>');
    expect(md).toContain('### ? UNKNOWN `cold@1.0.0`');
    expect(md).toContain('Reanimation failed (OFFLINE_CACHE_MISS): no tarball in the cache');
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
  });
});
