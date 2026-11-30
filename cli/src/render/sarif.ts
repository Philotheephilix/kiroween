import { createHash } from 'node:crypto';
import path from 'node:path';
import { CATALOGUE, FINDING_CODES } from '../catalogue.js';
import type { Finding, PatientResult, ScanResult, Severity } from '../types.js';
import { visible } from './report.js';

/**
 * SARIF 2.1.0 for GitHub code scanning (.kiro/specs/post-mortem,
 * Requirement 1): `depguard scan --sarif <file>`, then
 * github/codeql-action/upload-sarif. A pure function of a ScanResult.
 *
 * Every rule is a finding code from the catalogue. Each critical or warn
 * finding is one result (info findings are context, not alerts), and every
 * UNKNOWN body is one note. The primary location is the package's entry in
 * the lockfile, the one file of the evidence that lives in the repository,
 * so the alert lands on a line a reviewer can open; the file in
 * node_modules, when the finding names one, is a related location.
 */

export const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';
const INFORMATION_URI = 'https://github.com/Philotheephilix/kiroween';
const HELP_URI = 'https://github.com/Philotheephilix/kiroween#finding-codes';
/** Rule for a body that could not be verified: not a finding of any organ. */
export const UNKNOWN_RULE = 'UNKNOWN_BODY';
/** GitHub caps a result's message; evidence beyond this is cut. */
const MAX_MESSAGE = 4000;

export interface SarifOptions {
  /** Paths are made relative to this directory (the repository checkout) when they lie inside; default the scan root. */
  base?: string;
  /** The lockfile's text, to point each result at its package's line (default: line 1). */
  lockfileText?: string;
}

type Level = 'error' | 'warning' | 'note';
const LEVEL: Record<Severity, Level> = { critical: 'error', warn: 'warning', info: 'note' };
/** GitHub's security-severity: critical ≥ 9.0, high ≥ 7.0, medium ≥ 4.0. */
const SECURITY_SEVERITY: Record<Severity, string> = { critical: '9.5', warn: '5.0', info: '1.0' };

interface Location {
  physicalLocation: { artifactLocation: { uri: string; uriBaseId?: string }; region?: { startLine: number } };
  message?: { text: string };
}

function posix(p: string): string {
  return p.split(path.sep).join('/');
}

/** A URI relative to `base` (with %SRCROOT%) when inside it, else an absolute file: URI. */
function artifact(absolute: string, base: string): { uri: string; uriBaseId?: string } {
  const relative = path.relative(base, absolute);
  if (relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    return { uri: posix(relative).split('/').map(encodeURIComponent).join('/'), uriBaseId: '%SRCROOT%' };
  }
  const forward = posix(absolute);
  return { uri: `file://${forward.startsWith('/') ? '' : '/'}${forward.split('/').map(encodeURIComponent).join('/')}` };
}

/** 1-based line of `"<id>": {` in the lockfile, or 1. */
export function lockfileLine(text: string | undefined, id: string): number {
  return lineFinder(text)(id);
}

/** Looks many ids up in one lockfile: newline offsets are counted once, then each line is a binary search. */
function lineFinder(text: string | undefined): (id: string) => number {
  if (text === undefined) return () => 1;
  const newlines: number[] = [];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) newlines.push(i);
  return (id) => {
    const at = text.indexOf(`${JSON.stringify(id)}: {`);
    if (at === -1) return 1;
    let lo = 0;
    let hi = newlines.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((newlines[mid] as number) < at) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
}

/** Where the scanned project sits in the checkout, so two projects in one repository keep separate alerts. */
function automationPath(base: string, root: string): string {
  const relative = path.relative(base, root);
  if (relative === '') return '.';
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return path.basename(root);
  return posix(relative);
}

function fingerprint(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

function cut(text: string): string {
  return text.length <= MAX_MESSAGE ? text : `${text.slice(0, MAX_MESSAGE - 1)}…`;
}

/**
 * Every catalogue code as a rule at its catalogue severity, plus one variant rule
 * (`CODE/warn`) for each code an organ reported at another severity: GitHub takes an
 * alert's security severity from its rule, so a scar must not borrow a MONSTER's 9.5.
 */
function rules(variants: ReadonlyMap<string, Severity>): unknown[] {
  const rule = (code: string, severity?: Severity): unknown => {
    const entry = CATALOGUE[code];
    if (!entry) throw new Error(`no catalogue entry for ${code}`);
    const level = severity ?? entry.severity;
    return {
      id: severity === undefined ? code : `${code}/${severity}`,
      name: code
        .toLowerCase()
        .split('_')
        .map((w, i) => (i === 0 ? w : `${w.charAt(0).toUpperCase()}${w.slice(1)}`))
        .join(''),
      shortDescription: { text: entry.meaning.split(/(?<=\.)\s/)[0] ?? entry.meaning },
      fullDescription: { text: entry.meaning },
      help: { text: entry.remedy, markdown: `${entry.meaning}\n\n**What to do:** ${entry.remedy}` },
      helpUri: HELP_URI,
      defaultConfiguration: { level: LEVEL[level] },
      properties: { tags: ['security', 'supply-chain', entry.organ], 'security-severity': SECURITY_SEVERITY[level] },
    };
  };
  const out: unknown[] = FINDING_CODES.map((code) => rule(code));
  for (const [id, severity] of variants) out.push(rule(id.slice(0, id.lastIndexOf('/')), severity));
  out.push({
    id: UNKNOWN_RULE,
    name: 'unknownBody',
    shortDescription: { text: 'The true body could not be reanimated, so this package was not verified.' },
    fullDescription: { text: 'No published body could be rebuilt for this package (offline cache miss, git or file dependency, a registry that needs a login, a network failure). It is neither condemned nor passed.' },
    help: { text: 'Run online or warm the npm cache (npm ci) and retry; use depguard seal for packages that have no published body.' },
    helpUri: HELP_URI,
    defaultConfiguration: { level: 'note' },
    properties: { tags: ['security', 'supply-chain'], 'security-severity': SECURITY_SEVERITY.info },
  });
  return out;
}

export function toSarif(result: ScanResult, opts: SarifOptions = {}): unknown {
  const base = opts.base ?? result.root;
  const lockfile = artifact(result.lockfile, base);
  const lineOf = lineFinder(opts.lockfileText);
  const at = (r: PatientResult): Location => ({ physicalLocation: { artifactLocation: lockfile, region: { startLine: lineOf(r.id) } } });
  const results: unknown[] = [];
  // Two findings with the same code, package, file and organ (two MAL advisories, say) need distinct fingerprints, or code scanning merges them.
  const seen = new Map<string, number>();
  const variants = new Map<string, Severity>();
  const findingResult = (r: PatientResult, f: Finding): unknown => {
    const parts = [f.code, r.id, f.file ?? '', f.organ];
    const key = parts.join('\0');
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    const who = visible(`${r.name}${r.version === '' ? '' : `@${r.version}`}`);
    const where = visible(f.file === undefined ? r.id : `${r.id}/${f.file}`);
    const text = cut(`${f.severity === 'critical' ? 'MONSTER' : 'Scar'} ${who} (${where}): ${visible(f.message)}${f.detail ? `\n${f.detail.split('\n').slice(0, 12).map(visible).join('\n')}` : ''}`);
    const overridden = CATALOGUE[f.code] !== undefined && CATALOGUE[f.code]?.severity !== f.severity;
    const ruleId = overridden ? `${f.code}/${f.severity}` : f.code;
    if (overridden) variants.set(ruleId, f.severity);
    const out: Record<string, unknown> = {
      ruleId,
      level: LEVEL[f.severity],
      message: { text },
      locations: [at(r)],
      partialFingerprints: { 'dependencyGuard/v1': n === 0 ? fingerprint(...parts) : fingerprint(...parts, String(n)) },
      properties: { organ: f.organ, package: visible(`${r.name}@${r.version}`), installPath: visible(r.id), verdict: r.verdict },
    };
    if (f.file !== undefined) {
      out['relatedLocations'] = [{ id: 1, physicalLocation: { artifactLocation: artifact(path.join(result.root, ...r.id.split('/'), ...f.file.split('/')), base) }, message: { text: 'the file on disk' } }];
    }
    return out;
  };
  for (const r of result.patients) {
    for (const f of r.organs.flatMap((o) => o.findings)) {
      if (f.severity === 'info') continue;
      results.push(findingResult(r, f));
    }
    if (r.verdict === 'UNKNOWN') {
      const why = r.reanimationError ? `${r.reanimationError.reason}: ${r.reanimationError.message}` : (r.organs.find((o) => o.organ === 'byte-diff')?.summary ?? 'not examined');
      results.push({
        ruleId: UNKNOWN_RULE,
        level: 'note',
        message: { text: cut(`UNKNOWN ${visible(`${r.name}@${r.version}`)} (${visible(r.id)}): ${visible(why)}`) },
        locations: [at(r)],
        partialFingerprints: { 'dependencyGuard/v1': fingerprint(UNKNOWN_RULE, r.id) },
        properties: { package: visible(`${r.name}@${r.version}`), installPath: visible(r.id), verdict: r.verdict },
      });
    }
  }
  return {
    $schema: SARIF_SCHEMA,
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'Dependency Guard',
            semanticVersion: result.tool.version,
            version: result.tool.version,
            informationUri: INFORMATION_URI,
            rules: rules(new Map([...variants].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))),
          },
        },
        automationDetails: { id: `dependency-guard/${automationPath(base, result.root)}/` },
        invocations: [{ executionSuccessful: true }],
        results,
        properties: { verdict: result.verdict, summary: result.summary },
      },
    ],
  };
}
