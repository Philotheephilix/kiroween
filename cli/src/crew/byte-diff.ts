import type { Body, ExamContext, Examiner, FileFingerprint, Finding, InstalledBody, Patient, ReanimationReason } from '../types.js';
import {
  addedFileExcerpt,
  binTargets,
  bySeverity,
  cachePoisonNotes,
  defineExaminer,
  explainByPatch,
  finding,
  installedFingerprint,
  isCodeLike,
  isNestedModulePath,
  isProbablyText,
  jsonChanges,
  lineDiffExcerpt,
  looksExecutable,
  npmBinShebangFix,
  patchesFor,
  patchNames,
  pathList,
  plural,
  printable,
  publishedInstallScripts,
  shortHash,
  sortedKeys,
  summaryOf,
  trueBodyOf,
} from './shared.js';
import type { Examination } from './shared.js';

/**
 * Byte-diff: do the installed files match the true body, byte for byte?
 * Requirement 1 of .kiro/specs/autopsy-crew.
 */

const ORGAN = 'byte-diff' as const;

const NO_BODY_REASONS: Record<ReanimationReason, string> = {
  NO_INTEGRITY: 'no integrity recorded to verify a body against',
  NOT_REGISTRY_SOURCE: 'not a registry package, so no published body exists',
  OFFLINE_CACHE_MISS: 'offline, and the npm cache does not hold the tarball',
  INTEGRITY_MISMATCH: 'the tarball does not match the ledger integrity',
  NOT_FOUND: 'the registry has no such version',
  FETCH_FAILED: 'the tarball could not be downloaded',
  CORRUPT_TARBALL: 'the verified tarball could not be read',
};

export const byteDiff: Examiner = defineExaminer(ORGAN, 'Byte-diff', examineBytes);

async function examineBytes(ctx: ExamContext): Promise<Examination> {
  const installed = ctx.patient.installed;
  if (!installed) return { examined: false, summary: 'not installed', findings: [] };
  const { body, missing } = await trueBodyOf(ctx);
  if (!body) return noBody(ctx, missing);

  const findings: Finding[] = [];
  const poison = cachePoisonNotes(body.notes);
  if (poison.length > 0) {
    findings.push(finding(ORGAN, 'CACHE_POISONED', 'an npm cache entry failed verification and was ignored', { detail: poison.map(printable).join('\n') }));
  }
  const autopsy = new Autopsy(ctx, body, installed);
  const matched = await autopsy.examinePublishedFiles(findings);
  autopsy.examineExtraFiles(findings);
  return { examined: true, summary: summarize(findings, matched), findings };
}

function noBody(ctx: ExamContext, bundledMissing: string | undefined): Examination {
  const failure = ctx.reanimationError;
  const { name, version } = ctx.patient;
  const poisoned = failure && cachePoisonNotes([failure.message]).length > 0
    ? [finding(ORGAN, 'CACHE_POISONED', 'an npm cache entry failed verification and was ignored', { detail: printable(failure.message) })]
    : [];
  if (!bundledMissing && failure?.reason === 'INTEGRITY_MISMATCH') {
    return {
      examined: false,
      summary: 'served tarball contradicts the ledger integrity',
      findings: [
        finding(ORGAN, 'LEDGER_BODY_MISMATCH', `the tarball served for ${name}@${version} does not match the lockfile integrity`, {
          detail: printable(failure.message),
        }),
        ...poisoned,
      ],
    };
  }
  const why = bundledMissing ?? (failure ? NO_BODY_REASONS[failure.reason] : 'the true body could not be reanimated');
  const detail = [failure?.message, bundledMissing && ctx.patient.ledger?.inBundle ? 'its own registry copy is not used: bundled files may legitimately differ from it' : undefined]
    .filter((s): s is string => !!s)
    .map(printable)
    .join('\n');
  const findings = [finding(ORGAN, 'NO_BODY', `true body unavailable: ${why}${failure && !bundledMissing ? ` (${failure.reason})` : ''}`, { detail }), ...poisoned];
  return { examined: false, summary: `no true body: ${why}`, findings };
}

interface Donor {
  patient: Patient;
  body: Body;
}

interface DonorIndex {
  byHash: Map<string, { donor: Donor; file: string }>;
  patients: Patient[];
}

/** One examination of one installed body against its true body. */
class Autopsy {
  private readonly symlinks: Set<string>;
  private readonly bins: Set<string>;
  private readonly installScripts: string[];
  private donorIndex: Promise<DonorIndex> | undefined;

  constructor(
    private readonly ctx: ExamContext,
    private readonly body: Body,
    private readonly installed: InstalledBody,
  ) {
    this.symlinks = new Set(installed.symlinks);
    this.bins = binTargets(body.manifest, body.files.keys());
    this.installScripts = Object.keys(publishedInstallScripts(body.manifest, body.files));
  }

  /** Step 2: every true-body file. Returns how many matched byte for byte. */
  async examinePublishedFiles(findings: Finding[]): Promise<number> {
    const missing: string[] = [];
    const linkedDirs = new Map<string, number>();
    let matched = 0;
    for (const file of sortedKeys(this.body.files)) {
      const expected = this.body.files.get(file) as FileFingerprint;
      if (this.symlinks.has(file)) {
        findings.push(finding(ORGAN, 'FILE_REPLACED_BY_SYMLINK', `${printable(file)} is now a symlink`, { file, detail: `published as a regular file (sha512 ${shortHash(expected.sha512)}); the symlink is not followed` }));
        continue;
      }
      const linkedDir = this.symlinkAncestor(file);
      if (linkedDir) {
        linkedDirs.set(linkedDir, (linkedDirs.get(linkedDir) ?? 0) + 1);
        continue;
      }
      const actual = installedFingerprint(this.ctx.patient, file);
      if (!actual) {
        const deleting = patchesFor(this.ctx, file).filter((p) => p.deletes);
        if (deleting.length > 0) {
          findings.push(finding(ORGAN, 'PATCHED', `${printable(file)} deleted exactly as ${patchNames(this.ctx, deleting)} says`, { file }));
        } else {
          missing.push(file);
        }
        continue;
      }
      if (actual.sha512 === expected.sha512) {
        matched++;
        continue;
      }
      findings.push(await this.explainChange(file, expected, actual));
    }
    for (const [dir, count] of [...linkedDirs].sort(([a], [b]) => (a < b ? -1 : 1))) {
      findings.push(finding(ORGAN, 'FILE_REPLACED_BY_SYMLINK', `${printable(dir)}/ is now a symlink, replacing ${plural(count, 'published file')}`, { file: dir, detail: 'the symlink is not followed; Node will load these files from wherever it points' }));
    }
    if (missing.length > 0) {
      const [only] = missing;
      findings.push(
        missing.length === 1 && only !== undefined
          ? finding(ORGAN, 'FILE_MISSING', `${printable(only)} is missing from disk`, { file: only })
          : finding(ORGAN, 'FILE_MISSING', `${plural(missing.length, 'published file')} missing from disk`, { detail: pathList(missing) }),
      );
    }
    return matched;
  }

  /** Step 3: every installed file (and symlink) that is not in the true body. */
  examineExtraFiles(findings: Finding[]): void {
    const grown: string[] = [];
    const data: string[] = [];
    const bodyFiles = sortedKeys(this.body.files);
    const extraLinks = this.installed.symlinks.filter(
      (l) => !this.body.files.has(l) && !isNestedModulePath(l) && !bodyFiles.some((f) => f.startsWith(`${l}/`)),
    );
    const extras = [...sortedKeys(this.installed.files).filter((f) => !this.body.files.has(f)), ...extraLinks].sort();
    for (const file of extras) {
      const isLink = !this.installed.files.has(file);
      const bytes = isLink ? undefined : this.installed.read(file);
      if (bytes) {
        const creating = explainByPatch(undefined, bytes, patchesFor(this.ctx, file));
        if (creating) {
          findings.push(finding(ORGAN, 'PATCHED', `${printable(file)} created exactly as ${patchNames(this.ctx, creating)} says`, { file }));
          continue;
        }
      }
      if (this.installScripts.length > 0) {
        grown.push(file);
      } else if (isCodeLike(file) || looksExecutable(bytes)) {
        findings.push(this.addedCode(file, bytes, isLink));
      } else {
        data.push(file);
      }
    }
    if (grown.length > 0) {
      findings.push(
        finding(ORGAN, 'FILE_GROWN', `${plural(grown.length, 'file')} grown by the published ${this.installScripts.join('/')} script`, {
          detail: pathList(grown),
          ...(grown.length === 1 ? { file: grown[0] } : {}),
        }),
      );
    }
    if (data.length > 0) {
      findings.push(
        finding(ORGAN, 'FILE_ADDED_DATA', data.length === 1 ? `${printable(data[0] ?? '')} added after publication (not code)` : `${plural(data.length, 'non-code file')} added after publication`, {
          detail: pathList(data),
          ...(data.length === 1 ? { file: data[0] } : {}),
        }),
      );
    }
  }

  private addedCode(file: string, bytes: Buffer | undefined, isLink: boolean): Finding {
    if (isLink) {
      return finding(ORGAN, 'FILE_ADDED', `${printable(file)} stitched in as a symlink`, { file, detail: 'a symlink with a code-like name; not followed' });
    }
    const content = bytes ?? Buffer.alloc(0);
    const detail = isProbablyText(content)
      ? addedFileExcerpt(content.toString('utf8'))
      : `binary file, ${content.length} bytes, sha512 ${shortHash(this.installed.files.get(file)?.sha512 ?? '')}`;
    return finding(ORGAN, 'FILE_ADDED', `${printable(file)} stitched in after publication`, { file, detail });
  }

  /** A published file whose bytes differ: shebang fix → patch → transplant → FILE_MODIFIED. */
  private async explainChange(file: string, expected: FileFingerprint, actual: FileFingerprint): Promise<Finding> {
    const canonical = this.body.read(file);
    const disk = this.installed.read(file);
    if (canonical && disk) {
      if (this.bins.has(file)) {
        const fixed = npmBinShebangFix(canonical);
        if (fixed?.equals(disk)) {
          return finding(ORGAN, 'NPM_BIN_SHEBANG_FIXED', `${printable(file)} hashbang line ending changed from CRLF to LF by npm`, { file, detail: 'npm bin-links rewrites "#!…\\r\\n" to "#!…\\n" in bin targets; nothing else changed' });
        }
      }
      const patches = explainByPatch(canonical, disk, patchesFor(this.ctx, file));
      if (patches) {
        const text = isProbablyText(canonical) && isProbablyText(disk) ? lineDiffExcerpt(canonical.toString('utf8'), disk.toString('utf8')) : undefined;
        return finding(ORGAN, 'PATCHED', `${printable(file)} changed exactly as ${patchNames(this.ctx, patches)} says`, { file, ...(text ? { detail: text.excerpt } : {}) });
      }
    }
    const transplant = await this.transplantFor(file, actual);
    if (transplant) return transplant;
    const modified = this.modified(file, expected, actual, canonical, disk);
    const twin = await this.donorDiskTwin(actual.sha512);
    if (twin) {
      modified.detail = `${modified.detail ?? ''}\nnot a transplant: the same bytes sit at ${printable(twin)}, but they match no verified dependency body`.trim();
    }
    return modified;
  }

  private modified(file: string, expected: FileFingerprint, actual: FileFingerprint, canonical: Buffer | undefined, disk: Buffer | undefined): Finding {
    const name = printable(file);
    if (canonical && disk && isProbablyText(canonical) && isProbablyText(disk)) {
      const before = canonical.toString('utf8');
      const after = disk.toString('utf8');
      const diff = lineDiffExcerpt(before, after);
      if (diff.added === 0 && diff.removed === 0) {
        return finding(ORGAN, 'FILE_MODIFIED', `${name} altered after publication (final newline only)`, { file, detail: 'only the newline at the end of the file changed' });
      }
      const json = file.endsWith('.json') ? jsonChanges(before, after) : undefined;
      if (json && diff.added + diff.removed > 2 * json.changes.length + 2) {
        // A rewritten JSON file (e.g. reformatted while a script was stitched in): show what changed, not every line.
        return finding(ORGAN, 'FILE_MODIFIED', `${name} altered after publication (${json.summary})`, { file, detail: json.excerpt });
      }
      return finding(ORGAN, 'FILE_MODIFIED', `${name} altered after publication (+${diff.added} −${diff.removed})`, { file, detail: diff.excerpt });
    }
    const hashes = `sha512 ${shortHash(expected.sha512)} → ${shortHash(actual.sha512)}`;
    if (!canonical || !disk) {
      return finding(ORGAN, 'FILE_MODIFIED', `${name} altered after publication`, { file, detail: `${hashes}\n(content unreadable for a line diff)` });
    }
    const detail = `binary content changed (${expected.size} → ${actual.size} bytes)\n${hashes}`;
    return finding(ORGAN, 'FILE_MODIFIED', `${name} altered after publication (binary)`, { file, detail });
  }

  /**
   * Requirement 1.7: a package with a published install script may replace one
   * of its files with a byte-identical file of a dependency, as esbuild's
   * postinstall hard-links node_modules/@esbuild/<platform>/bin/esbuild over
   * bin/esbuild. The donor is compared by its TRUE body, never its disk copy.
   */
  private async transplantFor(file: string, actual: FileFingerprint): Promise<Finding | undefined> {
    if (this.installScripts.length === 0) return undefined;
    const match = (await this.donors()).byHash.get(actual.sha512);
    if (!match) return undefined;
    const { donor, file: donorFile } = match;
    const donorName = `${donor.body.name}@${donor.body.version}`;
    const scripts = publishedInstallScripts(this.body.manifest, this.body.files);
    const scriptText = this.installScripts.map((s) => `${s} (\`${printable(scripts[s] ?? '')}\`)`).join(', ');
    return finding(ORGAN, 'TRANSPLANT', `${printable(file)} transplanted from ${donorName} by the published ${this.installScripts.join('/')} script`, {
      file,
      detail: [
        `${this.body.name}'s published ${scriptText} replaced ${printable(file)} with the file at ${printable(donor.patient.id)}/${printable(donorFile)}, as esbuild-style installers do with a hard link.`,
        `That file is byte-identical to ${printable(donorFile)} in the verified true body of ${donorName} (sha512 ${shortHash(actual.sha512)}).`,
      ].join('\n'),
    });
  }

  /**
   * When a modified file of a package with install scripts equals a file of a
   * dependency's DISK copy (a hard link was written through, or both were
   * replaced), say so: it is evidence, never an explanation.
   */
  private async donorDiskTwin(sha512: string): Promise<string | undefined> {
    if (this.installScripts.length === 0) return undefined;
    for (const patient of (await this.donors()).patients) {
      const files = patient.installed?.files;
      if (!files) continue;
      for (const f of sortedKeys(files)) if (files.get(f)?.sha512 === sha512) return `${patient.id}/${f}`;
    }
    return undefined;
  }

  /** The resolved dependencies, and sha512 → first donor file with that hash over their TRUE bodies. */
  private donors(): Promise<DonorIndex> {
    this.donorIndex ??= this.buildDonorIndex();
    return this.donorIndex;
  }

  private async buildDonorIndex(): Promise<DonorIndex> {
    const index: DonorIndex = { byHash: new Map(), patients: [] };
    const names = new Set<string>();
    for (const field of ['optionalDependencies', 'dependencies'] as const) {
      const deps: unknown = this.body.manifest[field];
      if (deps && typeof deps === 'object' && !Array.isArray(deps)) for (const n of Object.keys(deps)) names.add(n);
    }
    for (const depName of [...names].sort()) {
      const patient = this.ctx.resolveDependency(this.ctx.patient.id, depName);
      if (!patient || patient.id === this.ctx.patient.id) continue;
      index.patients.push(patient);
      let body: Body | undefined;
      try {
        body = await this.ctx.bodyOf(patient.id);
      } catch {
        body = undefined;
      }
      if (!body) continue;
      for (const f of sortedKeys(body.files)) {
        const fp = body.files.get(f);
        if (fp && !index.byHash.has(fp.sha512)) index.byHash.set(fp.sha512, { donor: { patient, body }, file: f });
      }
    }
    return index;
  }

  private symlinkAncestor(file: string): string | undefined {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (this.symlinks.has(dir)) return dir;
    }
    return undefined;
  }
}

function summarize(findings: Finding[], matched: number): string {
  const critical = bySeverity(findings, 'critical');
  const warn = bySeverity(findings, 'warn');
  const [firstCritical] = critical;
  if (critical.length === 1 && firstCritical) return summaryOf(firstCritical);
  if (critical.length > 1) {
    const allModified = critical.every((f) => f.code === 'FILE_MODIFIED');
    return allModified ? `${critical.length} files altered after publication` : `${critical.length} files altered or stitched in after publication`;
  }
  const [firstWarn] = warn;
  if (warn.length === 1 && firstWarn) return summaryOf(firstWarn);
  const match = `${plural(matched, 'file')} ${matched === 1 ? 'matches' : 'match'}`;
  if (warn.length > 1) return `${match}; ${warn.length} scars, none fatal`;
  const explained = findings.filter((f) => f.code === 'NPM_BIN_SHEBANG_FIXED').length;
  if (explained > 0) return `${match}, ${explained} fixed up by npm`;
  return matched === 1 ? 'the only file matches the true body' : `all ${matched} files match the true body`;
}
