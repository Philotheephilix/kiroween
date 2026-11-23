import type { Body, ExamContext, Examiner, Finding, InstalledBody, Severity } from '../types.js';
import {
  INSTALL_SCRIPTS,
  PREPARE_SCRIPTS,
  addedFileExcerpt,
  allLinesAdded,
  binTargets,
  bySeverity,
  changedLines,
  clipLine,
  defineExaminer,
  evidenceLine,
  explainByPatch,
  finding,
  installedFingerprint,
  isCodeLike,
  isProbablyText,
  looksExecutable,
  npmBinShebangFix,
  patchesFor,
  plural,
  printable,
  publishedInstallScripts,
  rootGypFiles,
  scriptsOf,
  sortedKeys,
  summaryOf,
  trueBodyOf,
} from './shared.js';
import type { ChangedLine, Examination } from './shared.js';

/**
 * Script-sniffer: was an install script stitched in, and does the altered
 * code reach for secrets, shells or the network? Requirement 2.
 */

const ORGAN = 'script-sniffer' as const;

export interface Capability {
  family: string;
  patterns: readonly RegExp[];
}

/** Case-sensitive patterns, applied only to added lines of altered/added code. */
export const CAPABILITIES: readonly Capability[] = [
  { family: 'secrets', patterns: [/\bprocess\.env\b/, /\bos\.homedir\s*\(/, /(?<![\w$])homedir\s*\(\s*\)/] },
  {
    family: 'credentials',
    patterns: [
      /\.npmrc\b/,
      /\.ssh\b/,
      /\bid_(?:rsa|dsa|ecdsa|ed25519)\b/,
      /\.aws\/credentials/,
      /\.git-credentials\b/,
      /\.netrc\b/,
      /_authToken\b/,
      /\b(?:NPM_TOKEN|GITHUB_TOKEN|GH_TOKEN|AWS_SECRET_ACCESS_KEY|AWS_ACCESS_KEY_ID)\b/,
    ],
  },
  {
    family: 'processes',
    patterns: [
      /\bchild_process\b/,
      /\bexecSync\s*\(/,
      /\bexecFile(?:Sync)?\s*\(/,
      /\bspawn(?:Sync)?\s*\(/,
      /(?<![\w$.])exec\s*\(/, // bare exec(…), not regex.exec(…)
      /\b(?:cp|child|childProcess|proc)\.(?:exec|fork)\s*\(/,
    ],
  },
  {
    family: 'network',
    patterns: [
      /\bhttps?\.(?:request|get)\s*\(/,
      /(?<![\w$])fetch\s*\(/,
      /\bnet\.(?:connect|createConnection)\s*\(/,
      /\bnew\s+WebSocket\b/,
      /\bdns\.\w/,
      /\bXMLHttpRequest\b/,
      /\brequire\(\s*['"](?:node:)?(?:https?|http2|net|tls|dgram)['"]\s*\)/,
      /\bfrom\s+['"](?:node:)?(?:https?|http2|net|tls|dgram)['"]/,
      /\bhttps?:\/\/\d{1,3}(?:\.\d{1,3}){3}\b/,
    ],
  },
  { family: 'dynamic code', patterns: [/(?<![\w$.])eval\s*\(/, /\bnew\s+Function\s*\(/, /\bvm\.runIn\w*/] },
  {
    family: 'hidden payloads',
    patterns: [
      /\bBuffer\.from\([^)]*['"]base64['"]/,
      /(?<![\w$.])atob\s*\(/,
      /['"`][A-Za-z0-9+/]{200,}={0,2}['"`]/,
      /['"`](?:[0-9a-fA-F]{2}){100,}['"`]/,
      /(?:\\x[0-9a-fA-F]{2}){50,}/,
    ],
  },
  {
    family: 'disk writes',
    patterns: [/\b(?:writeFileSync|appendFileSync|writeFile|appendFile|unlinkSync|rmSync|createWriteStream)\s*\(/],
  },
];

const MAX_QUOTED_LINES = 5;

export const scriptSniffer: Examiner = defineExaminer(ORGAN, 'Script-sniffer', examineScripts);

async function examineScripts(ctx: ExamContext): Promise<Examination> {
  const installed = ctx.patient.installed;
  if (!installed) return { examined: false, summary: 'not installed', findings: [] };
  const { body } = await trueBodyOf(ctx);
  if (!body) return { examined: false, summary: 'no true body to compare scripts with', findings: [] };

  const findings: Finding[] = [];
  const published = publishedInstallScripts(body.manifest, body.files);
  const publishedNames = Object.keys(published);
  if (publishedNames.length > 0) {
    const first = publishedNames[0] ?? '';
    const implicit = scriptsOf(body.manifest)['install'] === undefined && published['install'] !== undefined;
    const label = (n: string): string => (implicit && n === 'install' ? ` (implicit: ${rootGypFiles(body.files).map(printable).join(', ')})` : '');
    findings.push(
      finding(ORGAN, 'INSTALL_SCRIPT_PUBLISHED', `published ${publishedNames.join('/')} script: ${quote(published[first] ?? '')}${label(first)}`, {
        detail: publishedNames.map((n) => `${n}: ${printable(published[n] ?? '')}${label(n)}`).join('\n'),
      }),
    );
  }
  if (installed.manifest) {
    findings.push(...compareScripts(body, installed));
  } else {
    findings.push(finding(ORGAN, 'MANIFEST_UNREADABLE', 'installed package.json is missing or not valid JSON', { file: 'package.json' }));
  }
  findings.push(...sniffCapabilities(ctx, body, installed));
  return { examined: true, summary: summarize(findings, publishedNames), findings };
}

function quote(script: string, max = 80): string {
  return printable(clipLine(script, 0, max));
}

/** Requirement 2.1 / 2.2: effective lifecycle scripts, true body vs installed manifest. */
function compareScripts(body: Body, installed: InstalledBody): Finding[] {
  const manifest = installed.manifest ?? {};
  const findings: Finding[] = [];
  const was = publishedInstallScripts(body.manifest, body.files);
  const now = publishedInstallScripts(manifest, installed.files);
  const explicitNow = scriptsOf(manifest);
  for (const name of INSTALL_SCRIPTS) {
    const before = was[name];
    const after = now[name];
    if (before === after) continue;
    if (after !== undefined && before === undefined && name === 'install' && explicitNow['install'] === undefined) {
      findings.push(implicitGyp(body, installed));
    } else {
      findings.push(...scriptChange(name, before, after, 'critical'));
    }
  }
  const explicitWas = scriptsOf(body.manifest);
  for (const name of PREPARE_SCRIPTS) {
    const before = explicitWas[name];
    const after = explicitNow[name];
    if (before !== after) findings.push(...scriptChange(name, before, after, 'warn'));
  }
  return findings;
}

function scriptChange(name: string, before: string | undefined, after: string | undefined, severity: Severity): Finding[] {
  const note = severity === 'warn' ? '\nnpm does not run this script when installing a registry dependency' : '';
  if (before === undefined && after !== undefined) {
    return [
      finding(ORGAN, 'INSTALL_SCRIPT_ADDED', `${name} script stitched in: ${quote(after)}`, {
        file: 'package.json',
        severity,
        detail: `+ "${name}": ${printable(JSON.stringify(after))}${note}`,
      }),
    ];
  }
  if (before !== undefined && after === undefined) {
    return [finding(ORGAN, 'INSTALL_SCRIPT_REMOVED', `published ${name} script removed: ${quote(before)}`, { file: 'package.json' })];
  }
  if (before !== undefined && after !== undefined) {
    return [
      finding(ORGAN, 'INSTALL_SCRIPT_CHANGED', `${name} script changed after publication: ${quote(after)}`, {
        file: 'package.json',
        severity,
        detail: `- "${name}": ${printable(JSON.stringify(before))}\n+ "${name}": ${printable(JSON.stringify(after))}${note}`,
      }),
    ];
  }
  return [];
}

function implicitGyp(body: Body, installed: InstalledBody): Finding {
  const gyp = rootGypFiles(installed.files);
  const stitched = gyp.filter((f) => !body.files.has(f));
  const shown = (stitched.length > 0 ? stitched : gyp).map(printable).join(', ');
  const [first] = stitched.length > 0 ? stitched : gyp;
  const bytes = first === undefined ? undefined : installed.read(first);
  const excerpt = bytes && isProbablyText(bytes) ? `\n${addedFileExcerpt(bytes.toString('utf8'), 8)}` : '';
  const message =
    stitched.length > 0
      ? `${shown} stitched in: npm would run node-gyp rebuild`
      : `gypfile: false removed: npm would run node-gyp rebuild (${shown})`;
  return finding(ORGAN, 'IMPLICIT_INSTALL_SCRIPT', message, {
    file: first ?? 'package.json',
    detail: `npm adds "install": "node-gyp rebuild" when a root *.gyp file exists and no install/preinstall script is declared; gyp actions can run any command${excerpt}`,
  });
}

/**
 * Code whose added lines the JS-oriented patterns can judge. gyp files are
 * left out: node-gyp writes build/config.gypi (Node's own build config, full
 * of "lib/child_process.js") on every native build, and a stitched *.gyp is
 * already quoted by IMPLICIT_INSTALL_SCRIPT.
 */
function isSniffable(file: string, bytes: Buffer): boolean {
  if (/\.gypi?$/i.test(file)) return false;
  return isProbablyText(bytes) && (isCodeLike(file) || looksExecutable(bytes));
}

interface SniffTarget {
  file: string;
  kind: 'altered' | 'added';
  lines: ChangedLine[];
}

/** Altered or added code-like text files, minus the ones exactly explained by npm or a patch. */
function sniffTargets(ctx: ExamContext, body: Body, installed: InstalledBody): SniffTarget[] {
  const targets: SniffTarget[] = [];
  const bins = binTargets(body.manifest, body.files.keys());
  for (const file of sortedKeys(body.files)) {
    const actual = installedFingerprint(ctx.patient, file);
    if (!actual || actual.sha512 === body.files.get(file)?.sha512) continue;
    const disk = installed.read(file);
    if (!disk || !isSniffable(file, disk)) continue;
    const canonical = body.read(file);
    if (canonical) {
      if (bins.has(file) && npmBinShebangFix(canonical)?.equals(disk)) continue;
      if (explainByPatch(canonical, disk, patchesFor(ctx, file))) continue;
    }
    const lines =
      canonical && isProbablyText(canonical)
        ? changedLines(canonical.toString('utf8'), disk.toString('utf8')).filter((l) => l.op === '+')
        : allLinesAdded(disk.toString('utf8'));
    targets.push({ file, kind: 'altered', lines });
  }
  for (const file of sortedKeys(installed.files)) {
    if (body.files.has(file)) continue;
    const disk = installed.read(file);
    if (!disk || !isSniffable(file, disk)) continue;
    if (explainByPatch(undefined, disk, patchesFor(ctx, file))) continue;
    targets.push({ file, kind: 'added', lines: allLinesAdded(disk.toString('utf8')) });
  }
  return targets;
}

/** The capability families one line reaches for, with the index of the first match. */
export function capabilitiesOf(line: string): { families: string[]; at: number } {
  const families: string[] = [];
  let at = -1;
  for (const { family, patterns } of CAPABILITIES) {
    for (const pattern of patterns) {
      const m = pattern.exec(line);
      if (m) {
        families.push(family);
        if (at === -1 || m.index < at) at = m.index;
        break;
      }
    }
  }
  return { families, at: Math.max(0, at) };
}

/** Requirement 2.4. */
function sniffCapabilities(ctx: ExamContext, body: Body, installed: InstalledBody): Finding[] {
  const findings: Finding[] = [];
  for (const target of sniffTargets(ctx, body, installed)) {
    const families = new Set<string>();
    const quoted: string[] = [];
    for (const line of target.lines) {
      const hit = capabilitiesOf(line.text);
      if (hit.families.length === 0) continue;
      for (const f of hit.families) families.add(f);
      if (quoted.length < MAX_QUOTED_LINES) quoted.push(`${evidenceLine('+ ', line.text, hit.at)}   (line ${line.lineNo}: ${hit.families.join(', ')})`);
    }
    if (families.size === 0) continue;
    const ordered = CAPABILITIES.map((c) => c.family).filter((f) => families.has(f));
    findings.push(
      finding(ORGAN, 'SUSPICIOUS_CAPABILITY', `${printable(target.file)} reaches for ${ordered.join(', ')} in ${target.kind} code`, {
        file: target.file,
        detail: quoted.join('\n'),
      }),
    );
  }
  return findings;
}

function summarize(findings: Finding[], publishedNames: string[]): string {
  const critical = bySeverity(findings, 'critical');
  const warn = bySeverity(findings, 'warn');
  const [firstCritical] = critical;
  if (critical.length === 1 && firstCritical) return summaryOf(firstCritical);
  if (critical.length > 1) return `${plural(critical.length, 'install script')} stitched in or changed`;
  const [firstWarn] = warn;
  if (warn.length === 1 && firstWarn) return summaryOf(firstWarn);
  if (warn.length > 1) return `${warn.length} scars, none fatal`;
  if (publishedNames.length > 0) return `${publishedNames.join('/')} script as published`;
  return 'no install scripts stitched in';
}
