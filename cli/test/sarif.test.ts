import { describe, expect, it } from 'vitest';
import { FINDING_CODES } from '../src/catalogue.js';
import { safeJson } from '../src/cli.js';
import { lockfileLine, toSarif, UNKNOWN_RULE } from '../src/render/sarif.js';
import type { PatientResult, ScanResult } from '../src/types.js';

/** SARIF 2.1.0 for GitHub code scanning (.kiro/specs/post-mortem, Requirement 1). */

const ROOT = '/repo/app';

function patient(over: Partial<PatientResult>): PatientResult {
  return { id: 'node_modules/x', name: 'x', version: '1.0.0', verdict: 'ALIVE', organs: [], ...over };
}

function result(patients: PatientResult[]): ScanResult {
  return {
    tool: { name: 'dependency-guard', version: '0.1.0' },
    root: ROOT,
    lockfile: `${ROOT}/package-lock.json`,
    lockfileVersion: 3,
    offline: false,
    verdict: patients.some((p) => p.verdict === 'MONSTER') ? 'MONSTER' : 'ALIVE',
    summary: { examined: patients.length, alive: 0, monster: 0, unknown: 0, durationMs: 1 },
    patients,
    absent: [],
  };
}

const LOCK = `{
  "name": "app",
  "packages": {
    "": { "name": "app" },
    "node_modules/is-odd": {
      "version": "3.0.1"
    },
    "node_modules/gitdep": {
      "version": "1.0.0"
    }
  }
}
`;

const monster = patient({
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
        { organ: 'byte-diff', severity: 'critical', code: 'FILE_MODIFIED', message: 'index.js altered after publication (+1 −0)', file: 'index.js', detail: '+ // MALICIOUS: steal env' },
        { organ: 'byte-diff', severity: 'warn', code: 'FILE_MISSING', message: '1 published file missing', detail: 'README.md' },
      ],
    },
    { organ: 'provenance', vote: 'alive', summary: 'registry signature verified', findings: [{ organ: 'provenance', severity: 'info', code: 'SIGNATURE_VERIFIED', message: 'verified' }] },
  ],
});

const unknown = patient({
  id: 'node_modules/gitdep',
  name: 'gitdep',
  verdict: 'UNKNOWN',
  reanimationError: { reason: 'NOT_REGISTRY_SOURCE', message: 'comes from git' },
});

interface SarifRun {
  tool: { driver: { name: string; version: string; rules: { id: string; defaultConfiguration: { level: string }; properties: Record<string, unknown> }[] } };
  results: {
    ruleId: string;
    level: string;
    message: { text: string };
    locations: { physicalLocation: { artifactLocation: { uri: string; uriBaseId?: string }; region: { startLine: number } } }[];
    relatedLocations?: { physicalLocation: { artifactLocation: { uri: string } } }[];
    partialFingerprints: Record<string, string>;
  }[];
  automationDetails: { id: string };
}

function run(r: ScanResult, base = '/repo'): SarifRun {
  const sarif = toSarif(r, { base, lockfileText: LOCK }) as { version: string; runs: SarifRun[] };
  expect(sarif.version).toBe('2.1.0');
  return sarif.runs[0] as SarifRun;
}

describe('toSarif', () => {
  it('declares every finding code as a rule, plus one for UNKNOWN bodies', () => {
    const { rules } = run(result([])).tool.driver;
    expect(rules.map((r) => r.id)).toEqual([...FINDING_CODES, UNKNOWN_RULE]);
    const modified = rules.find((r) => r.id === 'FILE_MODIFIED');
    expect(modified?.defaultConfiguration.level).toBe('error');
    expect(modified?.properties['security-severity']).toBe('9.5');
    expect(rules.find((r) => r.id === 'FILE_MISSING')?.defaultConfiguration.level).toBe('warning');
    expect(rules.find((r) => r.id === 'KNOWN_MALWARE')?.properties['tags']).toContain('advisories');
  });

  it('turns critical and warn findings into results on the lockfile line, and skips info', () => {
    const { results } = run(result([monster, unknown]));
    expect(results.map((r) => [r.ruleId, r.level])).toEqual([
      ['FILE_MODIFIED', 'error'],
      ['FILE_MISSING', 'warning'],
      [UNKNOWN_RULE, 'note'],
    ]);
    const [modified, , gitdep] = results;
    expect(modified?.locations[0]?.physicalLocation).toEqual({ artifactLocation: { uri: 'app/package-lock.json', uriBaseId: '%SRCROOT%' }, region: { startLine: 5 } });
    expect(modified?.relatedLocations?.[0]?.physicalLocation.artifactLocation.uri).toBe('app/node_modules/is-odd/index.js');
    expect(modified?.message.text).toBe('MONSTER is-odd@3.0.1 (node_modules/is-odd/index.js): index.js altered after publication (+1 −0)\n+ // MALICIOUS: steal env');
    expect(gitdep?.locations[0]?.physicalLocation.region.startLine).toBe(8);
    expect(gitdep?.message.text).toContain('NOT_REGISTRY_SOURCE: comes from git');
  });

  it('gives each result a stable fingerprint and each project its own automation id', () => {
    const a = run(result([monster]));
    const b = run(result([monster]));
    expect(a.results[0]?.partialFingerprints).toEqual(b.results[0]?.partialFingerprints);
    expect(a.results[0]?.partialFingerprints['dependencyGuard/v1']).not.toBe(a.results[1]?.partialFingerprints['dependencyGuard/v1']);
    expect(a.automationDetails.id).toBe('dependency-guard/app/');
    expect(run(result([]), ROOT).automationDetails.id).toBe('dependency-guard/./');
  });

  it('keeps two findings of one code on one package apart (two malware advisories)', () => {
    const twice = patient({
      id: 'node_modules/evil',
      name: 'evil',
      verdict: 'MONSTER',
      organs: [
        {
          organ: 'advisories',
          vote: 'monster',
          summary: 'known malicious release (MAL-2026-1 +1)',
          findings: [
            { organ: 'advisories', severity: 'critical', code: 'KNOWN_MALWARE', message: 'evil@1.0.0 is a known malicious release (MAL-2026-1)' },
            { organ: 'advisories', severity: 'critical', code: 'KNOWN_MALWARE', message: 'evil@1.0.0 is a known malicious release (MAL-2026-7)' },
          ],
        },
      ],
    });
    const prints = run(result([twice])).results.map((r) => r.partialFingerprints['dependencyGuard/v1']);
    expect(prints).toHaveLength(2);
    expect(new Set(prints).size).toBe(2);
  });

  it('gives a finding reported below its catalogue severity a rule of its own, so a scar never borrows a MONSTER\'s security severity', () => {
    const scarred = patient({
      id: 'node_modules/is-odd',
      name: 'is-odd',
      version: '3.0.1',
      organs: [{ organ: 'script-sniffer', vote: 'alive', summary: 's', findings: [{ organ: 'script-sniffer', severity: 'warn', code: 'INSTALL_SCRIPT_ADDED', message: 'an install script that the published body also has' }] }],
    });
    const out = run(result([scarred]));
    expect(out.results[0]?.ruleId).toBe('INSTALL_SCRIPT_ADDED/warn');
    expect(out.results[0]?.level).toBe('warning');
    const variant = out.tool.driver.rules.find((r) => r.id === 'INSTALL_SCRIPT_ADDED/warn');
    expect(variant?.defaultConfiguration.level).toBe('warning');
    expect(variant?.properties['security-severity']).toBe('5.0');
    expect(out.tool.driver.rules.find((r) => r.id === 'INSTALL_SCRIPT_ADDED')?.properties['security-severity']).toBe('9.5');
    expect(run(result([monster])).tool.driver.rules.some((r) => r.id.includes('/'))).toBe(false);
  });

  it('uses an absolute file URI for a project outside the checkout', () => {
    const outside = run(result([monster]), '/elsewhere');
    expect(outside.results[0]?.locations[0]?.physicalLocation.artifactLocation).toEqual({ uri: 'file:///repo/app/package-lock.json' });
    expect(outside.automationDetails.id).toBe('dependency-guard/app/');
  });

  it('escapes control characters from untrusted names, and stays valid JSON', () => {
    const hostile = patient({
      id: 'node_modules/\u001b[2Jx',
      name: '\u001b[2Jx\u202e',
      verdict: 'MONSTER',
      organs: [{ organ: 'graph-drift', vote: 'monster', summary: 's', findings: [{ organ: 'graph-drift', severity: 'critical', code: 'LOOSE_FILE', message: 'loose\u2028file' }] }],
    });
    const text = safeJson(toSarif(result([hostile]), { base: '/repo' }));
    expect(text).not.toMatch(new RegExp('[\\u001b\\u202e\\u2028]'));
    const parsed = JSON.parse(text) as { runs: SarifRun[] };
    expect(parsed.runs[0]?.results[0]?.message.text).toContain('\\x1b[2Jx\\u202e');
    expect((parsed.runs[0]?.results[0] as unknown as { properties: { installPath: string } }).properties.installPath).toBe('node_modules/\\x1b[2Jx');
  });

  it('finds a package line in the lockfile, or falls back to line 1', () => {
    expect(lockfileLine(LOCK, 'node_modules/is-odd')).toBe(5);
    expect(lockfileLine(LOCK, 'node_modules/stray')).toBe(1);
    expect(lockfileLine(undefined, 'node_modules/is-odd')).toBe(1);
  });
});
