import path from 'node:path';
import { linkTarget } from '../disk.js';
import { parseSri } from '../sri.js';
import type { ExamContext, Examiner, Finding } from '../types.js';
import { bySeverity, defineExaminer, finding, printable, summaryOf } from './shared.js';
import type { Examination } from './shared.js';

/**
 * Graph-drift: does the installed graph match the ledger (stray limbs,
 * version drift, swapped identities, package folders swapped for symbolic
 * links)? A comparison of the ledger entry with the installed package.json
 * (plus one lstat of the package folder); it always examines. Requirement 4.
 */

const ORGAN = 'graph-drift' as const;

export const graphDrift: Examiner = defineExaminer(ORGAN, 'Graph-drift', examineGraph);

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

async function examineGraph(ctx: ExamContext): Promise<Examination> {
  const { patient } = ctx;
  const ledger = patient.ledger;
  const id = printable(patient.id);
  // A package folder that is itself a symbolic link (read, never followed). Recorded links never get here.
  const target = ledger?.link ? undefined : linkTarget(path.join(ctx.root, ...patient.id.split('/')));
  if (target !== undefined) {
    const recorded = ledger ? `the ledger records ${printable(ledger.name)}@${printable(ledger.version)} installed from ${printable(ledger.resolved ?? 'the registry')}` : 'the ledger does not record it';
    return {
      examined: true,
      summary: `symbolic link to ${printable(target)}`,
      findings: [
        finding(ORGAN, 'PACKAGE_DIR_SYMLINK', `${id} is a symbolic link to ${printable(target)}, and ${recorded}`, {
          detail: 'Node loads whatever the link points to; those bytes were not verified',
        }),
      ],
    };
  }
  if (!ledger) {
    return {
      examined: true,
      summary: 'stray: on disk, not in the ledger',
      findings: [
        finding(ORGAN, 'STRAY_PACKAGE', `${printable(patient.name)}@${printable(patient.version)} sits at ${id} but is not in the ledger`, {
          detail: 'npm did not install this package from the lockfile; something else put it there',
        }),
      ],
    };
  }

  const findings: Finding[] = [];
  /** Short summaries for findings whose message is too long to summarise well. */
  const short = new Map<Finding, string>();
  const manifest = patient.installed?.manifest;
  const installedName = text(manifest?.name);
  const installedVersion = text(manifest?.version);
  if (installedName !== undefined && installedName !== ledger.name) {
    const swap = finding(ORGAN, 'IDENTITY_SWAP', `${id} holds ${printable(installedName)}, but the ledger records ${printable(ledger.name)}`, {
      file: 'package.json',
      detail: `ledger:    ${printable(ledger.name)}@${printable(ledger.version)}\ninstalled: ${printable(installedName)}@${printable(installedVersion ?? '?')}`,
    });
    short.set(swap, `identity swap: ${printable(installedName)} posing as ${printable(ledger.name)}`);
    findings.push(swap);
  }
  if (installedVersion !== undefined && ledger.version !== '' && installedVersion !== ledger.version) {
    findings.push(
      finding(ORGAN, 'VERSION_DRIFT', `installed version ${printable(installedVersion)} differs from the ledger's ${printable(ledger.version)}`, {
        file: 'package.json',
        detail: `the body is examined against the version it claims (${printable(installedVersion)}); run npm ci to restore ${printable(ledger.version)}`,
      }),
    );
  }

  const resolved = ledger.resolved;
  const remote = resolved === undefined || /^https?:\/\//i.test(resolved);
  if (ledger.link) {
    findings.push(finding(ORGAN, 'NON_REGISTRY_SOURCE', `${id} is a link${resolved ? ` to ${printable(resolved)}` : ''}, not a published package`));
  } else if (!remote) {
    findings.push(finding(ORGAN, 'NON_REGISTRY_SOURCE', `${id} comes from ${printable(resolved ?? '')}, not a registry`, { detail: 'git, file and directory dependencies have no published body to compare with' }));
  } else if (resolved !== undefined && /^http:\/\//i.test(resolved)) {
    findings.push(finding(ORGAN, 'INSECURE_RESOLVED', `${id} resolves over plain http`, { detail: printable(resolved) }));
  }
  const ambiguous = ambiguousAlgorithm(ledger.integrity);
  if (ambiguous) {
    findings.push(
      finding(ORGAN, 'INTEGRITY_AMBIGUOUS', `the ledger pins ${printable(ledger.name)}@${printable(ledger.version)} to several different ${ambiguous} hashes`, {
        detail: `npm accepts a tarball that matches any one of them, so all but one are decoys; npm itself never writes this\n${printable(ledger.integrity ?? '')}`,
      }),
    );
  }
  if (!ledger.integrity && !ledger.link && !ledger.inBundle && remote) {
    findings.push(finding(ORGAN, 'NO_INTEGRITY_RECORDED', `the ledger records no integrity for ${printable(ledger.name)}@${printable(ledger.version)}`, { detail: 'the download was never pinned to a hash' }));
  }
  return { examined: true, summary: summarize(findings, short), findings };
}

/** The first algorithm for which an SRI string lists more than one distinct digest. */
function ambiguousAlgorithm(integrity: string | undefined): string | undefined {
  const seen = new Map<string, Set<string>>();
  for (const hash of parseSri(integrity ?? '')) {
    const digests = seen.get(hash.algorithm) ?? new Set<string>();
    digests.add(hash.digest.toString('hex'));
    seen.set(hash.algorithm, digests);
    if (digests.size > 1) return hash.algorithm;
  }
  return undefined;
}

function summarize(findings: Finding[], short: Map<Finding, string>): string {
  const serious = [...bySeverity(findings, 'critical'), ...bySeverity(findings, 'warn')];
  const [first] = serious;
  if (serious.length === 1 && first) return short.get(first) ?? summaryOf(first);
  if (serious.length > 1) return bySeverity(findings, 'critical').length > 0 ? `${serious.length} contradictions with the ledger` : `${serious.length} scars, none fatal`;
  if (findings.some((f) => f.code === 'NON_REGISTRY_SOURCE')) return 'matches the ledger (not a registry source)';
  return 'matches the ledger';
}
