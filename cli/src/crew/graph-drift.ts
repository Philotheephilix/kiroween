import { parseSri } from '../sri.js';
import type { Body, ExamContext, Examiner, Finding, InstalledBody, Patient, PatientAnomaly } from '../types.js';
import { bySeverity, defineExaminer, finding, pathList, plural, printable, publishedInstallScripts, publishedShape, summaryOf, trueBodyOf } from './shared.js';
import type { Examination } from './shared.js';

/**
 * Graph-drift: does the installed graph match the ledger (stray limbs,
 * version drift, swapped identities, forged ledger flags, and anything Node
 * can load that is not a package folder npm made)? A comparison of the
 * ledger entry with the installed package.json, of the census anomaly the
 * orchestrator recorded, and of the installed paths under node_modules
 * folders inside the package with its true body. It reads no disk and always
 * examines. Requirement 4.
 */

const ORGAN = 'graph-drift' as const;

export const graphDrift: Examiner = defineExaminer(ORGAN, 'Graph-drift', examineGraph);

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

async function examineGraph(ctx: ExamContext): Promise<Examination> {
  const { patient } = ctx;
  if (patient.anomaly) return examineAnomaly(patient, patient.anomaly);
  const ledger = patient.ledger;
  const id = printable(patient.id);
  const shadows = await shadowModules(ctx);
  /** Short summaries for findings whose message is too long to summarise well. */
  const short = new Map<Finding, string>();
  if (!ledger) {
    const stray = finding(ORGAN, 'STRAY_PACKAGE', `${printable(patient.name)}@${printable(patient.version)} sits at ${id} but is not in the ledger`, {
      detail: 'npm did not install this package from the lockfile; something else put it there',
    });
    if (shadows.length === 0) return { examined: true, summary: 'stray: on disk, not in the ledger', findings: [stray] };
    return { examined: true, summary: summarize([stray, ...shadows], short), findings: [stray, ...shadows] };
  }

  const findings: Finding[] = [...shadows];
  if (patient.forgedBundle) {
    const forged = finding(ORGAN, 'BUNDLE_FORGED', `the ledger marks ${printable(ledger.name)}@${printable(ledger.version)} as bundled (inBundle), but no package above ${id} bundles it`, {
      detail: 'npm only writes inBundle for packages shipped inside a parent package\'s tarball; without an integrity of its own this entry would never have been verified. It is examined as an ordinary registry package instead.',
    });
    short.set(forged, 'forged inBundle flag in the ledger');
    findings.push(forged);
  }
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
        detail: ctx.claimFailure
          ? `${printable(installedVersion)} cannot be reanimated (${ctx.claimFailure.reason}: ${printable(ctx.claimFailure.message)}), so the body is examined against the ledger's ${printable(ledger.version)}; run npm ci to restore it`
          : `the body is examined against the version it claims (${printable(installedVersion)}); run npm ci to restore ${printable(ledger.version)}`,
      }),
    );
  }

  const resolved = ledger.resolved;
  const remote = resolved === undefined || /^https?:\/\//i.test(resolved);
  if (patient.forgedLink) {
    const forged = finding(ORGAN, 'LINK_FORGED', `the ledger marks ${printable(ledger.name)}@${printable(ledger.version)} as a link, but records a registry tarball${ledger.integrity ? ' and an integrity' : ''} for ${id}`, {
      detail: `npm writes link entries with a relative folder and nothing else; this flag would keep a real package folder from being verified. It is examined as an ordinary registry package instead.${resolved ? `\nresolved: ${printable(resolved)}` : ''}`,
    });
    short.set(forged, 'forged link flag in the ledger');
    findings.push(forged);
  }
  if (ledger.link) {
    // Recorded links that are links never become patients (census.ts checks their target).
    const folder = finding(ORGAN, 'LINK_RETARGETED', `${id} is a real folder, but the ledger records a link${resolved ? ` to ${printable(resolved)}` : ''}`, {
      detail: 'npm installs link entries as symbolic links; this folder was put here by something else, and the ledger flag keeps it from being verified as a package',
    });
    short.set(folder, 'a real folder where the ledger records a link');
    findings.push(folder);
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

// ───────────────────────────── census anomalies ─────────────────────────────

const UNVERIFIED = 'Node loads whatever the link points to; those bytes were not verified';

/** What require() call reaches a loose file: Node tries x, x.js, x.json and x.node. */
function requestFor(name: string): string {
  return name.replace(/\.(?:js|json|node)$/, '');
}

/** A patient that is not a package folder npm made: condemned from the census record alone. */
function examineAnomaly(patient: Patient, anomaly: PatientAnomaly): Examination {
  const id = printable(patient.id);
  const name = printable(patient.name);
  const target = printable(anomaly.target ?? '');
  const recorded = anomaly.recorded === undefined ? undefined : printable(anomaly.recorded);
  const extra = anomaly.detail === undefined ? undefined : printable(anomaly.detail);
  const one = (summary: string, f: Finding): Examination => ({ examined: true, summary, findings: [f] });
  switch (anomaly.kind) {
    case 'loose-file': {
      const request = requestFor(name);
      return one(
        `loose ${anomaly.detail ? 'special file' : 'file'}: require('${request}') loads it`,
        finding(ORGAN, 'LOOSE_FILE', `${id} is ${extra ?? 'a file'} sitting among the packages${recorded ? `, where the ledger records ${recorded}` : ''}: require('${request}') loads it`, {
          detail: `in a node_modules folder Node tries ${request}, ${request}.js, ${request}.json and ${request}.node before the folder ${request}/; npm never puts files there, and nothing in it was verified`,
        }),
      );
    }
    case 'unlisted-directory':
      return one(
        'unlisted folder without package.json',
        finding(ORGAN, 'UNLISTED_DIRECTORY', `${id} is a folder without package.json that the ledger does not record: require('${name}') loads its index.js`, {
          detail: `${extra ?? 'it holds files'}; npm installs every package with its package.json, and nothing in this folder was verified`,
        }),
      );
    case 'unrecorded-link':
      return one(
        `symbolic link to ${target}`,
        finding(ORGAN, 'PACKAGE_DIR_SYMLINK', `${id} is a symbolic link to ${target}, and ${recorded ? `the ledger records ${recorded} installed there, not a link` : 'the ledger does not record it'}`, {
          detail: extra ? `${extra}. ${UNVERIFIED}` : UNVERIFIED,
        }),
      );
    case 'folder-link': {
      const what = patient.id.endsWith('/.bin')
        ? 'npm run and npx put this folder on PATH'
        : patient.id.endsWith('/node_modules')
          ? `Node resolves ${patient.id === 'node_modules' ? 'packages' : `the dependencies of ${printable(patient.id.slice(0, -'/node_modules'.length))}`} through it`
          : `every ${name}/* package is loaded through it`;
      return one(`folder swapped for a link to ${target}`, finding(ORGAN, 'PACKAGE_DIR_SYMLINK', `${id} is a symbolic link to ${target}: ${what}`, { detail: `npm never links this folder. ${UNVERIFIED}` }));
    }
    case 'retargeted-link':
      return one(
        'link retargeted away from the ledger',
        finding(ORGAN, 'LINK_RETARGETED', `${id} links to ${target}, but the ledger records a link to ${printable(anomaly.expected ?? '?')}`, {
          detail: extra ? `${extra}. ${UNVERIFIED}` : UNVERIFIED,
        }),
      );
    case 'bin-hijack':
      return one(
        `${name} is not the bin npm linked`,
        finding(ORGAN, 'BIN_LINK_HIJACKED', anomaly.target === undefined ? `${id} is not a link: ${extra ?? 'npm writes only links here'}` : `${id} links to ${target}: ${extra ?? 'no installed package declares it'}`, {
          detail: `${anomaly.expected ? `the bin npm would link: ${printable(anomaly.expected)}. ` : ''}npm run, npx and package scripts run node_modules/.bin entries by name; this one runs unverified code`,
        }),
      );
  }
}

// ───────────────────────────── node_modules folders inside a package ─────────────────────────────

/**
 * The node_modules folder (package-relative) a path lies in, when it is one
 * inside the package's own files ("src/node_modules"), which Node searches
 * before every verified package for require() calls made from that folder's
 * parent. Dot entries are skipped, like everywhere else. `link`: the path is a
 * symbolic link, which may be the node_modules folder itself.
 */
function innerModules(file: string, link: boolean): string | undefined {
  const segments = file.split('/');
  for (let i = 1; i < segments.length; i++) {
    if (segments[i] !== 'node_modules') continue;
    const next = segments[i + 1];
    if (next === undefined) return link ? file : undefined;
    return next.startsWith('.') ? undefined : segments.slice(0, i + 1).join('/');
  }
  return undefined;
}

/** The folder a package-relative node_modules folder serves ('' for the package root). */
function parentOf(folder: string): string {
  return folder === 'node_modules' ? '' : folder.slice(0, -'/node_modules'.length);
}

/**
 * Paths under node_modules folders inside the package that its true body does
 * not contain. Links and special files are never extracted from a tarball, so
 * they count without the body; regular files need it.
 */
async function shadowModules(ctx: ExamContext): Promise<Finding[]> {
  const installed: InstalledBody | undefined = ctx.patient.installed;
  if (!installed) return [];
  const candidates: { file: string; plain: boolean; folder: string }[] = [];
  const add = (file: string, plain: boolean, link: boolean): void => {
    const folder = innerModules(file, link);
    if (folder !== undefined) candidates.push({ file, plain, folder });
  };
  for (const file of installed.files.keys()) add(file, true, false);
  for (const file of installed.symlinks) add(file, false, true);
  for (const file of installed.special) add(file, false, false);
  if (candidates.length === 0) return [];

  let body: Body | undefined;
  if (candidates.some((c) => c.plain)) {
    try {
      body = (await trueBodyOf(ctx)).body;
    } catch {
      body = undefined;
    }
  }
  // A node_modules folder is searched only by require() calls from files under its parent. When
  // the true body has nothing there (node-gyp's build/node_modules/node-addon-api/*.mk), no
  // verified code resolves through it, and a published install script grows such folders:
  // byte-diff already weighs those files (FILE_GROWN). Such a folder is no shadow when it holds
  // only regular build-tool files; anything resolvable as a module stays a shadow.
  const grown = body && Object.keys(publishedInstallScripts(body.manifest, body.files)).length > 0 ? publishedShape(body.files) : undefined;
  const planted = new Map<string, { file: string; plain: boolean }[]>();
  for (const c of candidates) {
    if (c.plain && (!body || body.files.has(c.file))) continue;
    planted.set(c.folder, [...(planted.get(c.folder) ?? []), c]);
  }
  const findings: Finding[] = [];
  for (const folder of [...planted.keys()].sort()) {
    const entries = planted.get(folder) ?? [];
    if (grown && !grown.dirs.has(parentOf(folder)) && entries.every((e) => e.plain && isBuildToolOutput(e.file.slice(folder.length + 1)))) continue;
    const files = entries.map((e) => e.file).sort();
    const parent = parentOf(folder);
    findings.push(
      finding(ORGAN, 'SHADOW_MODULE', `${printable(folder)} holds ${plural(files.length, 'entry', 'entries')} the true body does not: require() calls from ${printable(parent)}/ resolve there first`, {
        file: folder,
        detail: `${pathList(files.map(printable))}\nNode searches this folder before every verified package; nothing in it was verified`,
      }),
    );
  }
  return findings;
}

/** What node-gyp (make, MSBuild) writes per target: makefiles, gyp configs, objects, archives, logs. */
const BUILD_TOOL_EXTENSIONS = /\.(?:mk|Makefile|gypi|d|o|a|node|stamp|lib|obj|pdb|exp|ilk|iobj|ipdb|tlog|lastbuildstate|recipe|log|rsp)$/;
const BUILD_TOOL_NAMES = new Set(['Makefile', 'config.gypi']);

/**
 * A file node-gyp writes under build/node_modules/<target>/ that no require()
 * resolves on its own: not a package.json, not an index.* (a folder's main),
 * not JavaScript or JSON, and no .node file directly in the node_modules folder
 * (require('x') tries x.node there). `inFolder` is relative to that folder.
 */
function isBuildToolOutput(inFolder: string): boolean {
  const segments = inFolder.split('/');
  const base = segments[segments.length - 1] ?? '';
  if (segments.length < 2 || base === 'package.json' || base.startsWith('index.')) return false;
  return BUILD_TOOL_NAMES.has(base) || BUILD_TOOL_EXTENSIONS.test(base);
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
