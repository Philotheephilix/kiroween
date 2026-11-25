import type { Body, ExamContext, Examiner, FileFingerprint, Finding, InstalledBody, ReanimationReason } from '../types.js';
import {
  DIFF_MAX_BYTES,
  READ_MAX_BYTES,
  addedFileExcerpt,
  binTargets,
  bySeverity,
  cachePoisonNotes,
  clipText,
  defineExaminer,
  dirOf,
  explainByPatch,
  finding,
  hostPrebuild,
  installedFingerprint,
  isBareFile,
  isCodeLike,
  isInertFile,
  isManifestFile,
  isNativeFile,
  isProbablyText,
  isPythonCacheOf,
  isScriptFile,
  jsonChanges,
  lineDiffExcerpt,
  looksExecutable,
  looksNative,
  npmBinShebangFix,
  patchesFor,
  patchNames,
  pathList,
  plural,
  prebuildHost,
  printable,
  publishedInstallScripts,
  publishedShape,
  resolutionShadow,
  runsNodeGypBuild,
  shortHash,
  sortedKeys,
  summaryOf,
  tooLargeToDiff,
  trueBodyOf,
} from './shared.js';
import type { Examination, PublishedShape } from './shared.js';

/**
 * Byte-diff: do the installed files match the true body, byte for byte?
 * Requirement 1 of .kiro/specs/autopsy-crew.
 *
 * The verdict comes from fingerprints alone (sha512 and size, computed by
 * disk.ts in bounded chunks), and every finding is recorded before any
 * evidence is gathered. Evidence (diff excerpts, JSON key changes, quoted
 * lines) is bounded in size and computed per finding inside its own guard:
 * a file too large or too strange to describe loses its excerpt, never the
 * verdict.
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

/** Declared dependencies examined as transplant donors, at most. */
const MAX_DONORS = 64;

/**
 * Largest added binary whose first bytes are sniffed (read whole once: the
 * installed-body contract has no partial read). Prisma's engines are ~20 MB.
 */
const SNIFF_MAX_BYTES = 128 * 1024 * 1024;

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
  await autopsy.examineExtraFiles(findings);
  autopsy.gatherEvidence();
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

// ───────────────────────────── transplant donors ─────────────────────────────

/** A dependency the patient's TRUE-BODY manifest declares, at a version the ledger records or the manifest pins. */
interface DonorCandidate {
  name: string;
  version: string;
  field: 'optionalDependencies' | 'dependencies';
  spec: string;
  /** Where npm installed it, when the ledger records it there at this version. */
  installedAt?: string;
}

interface DonorMatch {
  donor: DonorCandidate;
  body: Body;
  file: string;
}

/** Longest dependency spec read as a pinned version; semver caps a version at 256 characters. */
const SPEC_MAX = 256;

/** "1.2.3", "=1.2.3" or "v1.2.3": the one version an exact dependency spec allows. */
export function pinnedVersion(spec: string): string | undefined {
  // Trim first and match without leading or trailing \s*: "\s*=?\s*" and "\s*$" are quadratic
  // on long whitespace runs (DG-SEC-09); the length cap bounds the rest.
  const text = spec.trim();
  if (text.length > SPEC_MAX) return undefined;
  return /^(?:=\s*)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(text)?.[1];
}

const HOST_PLATFORM: Record<string, readonly string[]> = {
  linux: ['linux'],
  darwin: ['darwin', 'macos', 'mac', 'osx', 'apple'],
  win32: ['win32', 'windows', 'win'],
};
const HOST_ARCH: Record<string, readonly string[]> = {
  x64: ['x64', 'amd64', 'x86_64', '64'],
  arm64: ['arm64', 'aarch64'],
  ia32: ['ia32', 'x86', '32'],
  arm: ['arm', 'armv7', 'armv7l'],
};

/** Does a package name read like a binary package for the machine running the scan (esbuild's @esbuild/linux-x64)? */
function namesThisHost(name: string): boolean {
  const tokens = new Set(name.toLowerCase().split(/[^a-z0-9_]+/));
  const platform = HOST_PLATFORM[process.platform] ?? [process.platform];
  const arch = HOST_ARCH[process.arch] ?? [process.arch];
  return platform.some((t) => tokens.has(t)) && arch.some((t) => tokens.has(t));
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Requirement 1.7: where a transplanted file may come from. Only packages the
 * patient's TRUE-BODY manifest declares in optionalDependencies or
 * dependencies, only at the version the ledger records for the copy Node
 * resolves (never a stray: it has no ledger record) or at the exact version
 * the manifest pins, and only through `ctx.publishedBody()`, the verified
 * published body (works when npm skipped an optional platform package: the
 * ledger still records its integrity). Never a disk copy.
 *
 * Candidates are tried lazily, installed ones first, then packages whose name
 * reads like this machine's platform (where esbuild-style installers fetch
 * from when npm skipped them), then the rest; the search stops at the first
 * verified body holding the bytes, so a clean install costs one reanimation.
 */
class DonorSearch {
  private candidates: DonorCandidate[] | undefined;
  private readonly bodies = new Map<number, Promise<{ body: Body; byHash: Map<string, string[]> } | undefined>>();

  constructor(
    private readonly ctx: ExamContext,
    private readonly body: Body,
  ) {}

  list(): DonorCandidate[] {
    this.candidates ??= this.declared();
    return this.candidates;
  }

  async find(sha512: string, accept: (donorFile: string) => boolean): Promise<DonorMatch | undefined> {
    const list = this.list();
    for (let i = 0; i < list.length; i++) {
      const loaded = await this.load(i);
      // Only native binaries transplant: never a donor's script, whatever its name.
      const file = loaded?.byHash.get(sha512)?.find((f) => accept(f) && looksNative(loaded.body.read(f)?.subarray(0, 8)));
      const donor = list[i];
      if (loaded && donor && file !== undefined) return { donor, body: loaded.body, file };
    }
    return undefined;
  }

  /** The verified published body of candidate i, indexed sha512 → its files with those bytes (sorted). */
  private load(i: number): Promise<{ body: Body; byHash: Map<string, string[]> } | undefined> {
    let pending = this.bodies.get(i);
    if (!pending) {
      const donor = this.list()[i];
      pending = (async () => {
        if (!donor) return undefined;
        let body: Body | undefined;
        try {
          body = await this.ctx.publishedBody(donor.name, donor.version);
        } catch {
          body = undefined;
        }
        if (!body) return undefined;
        const byHash = new Map<string, string[]>();
        for (const f of sortedKeys(body.files)) {
          const fp = body.files.get(f);
          if (fp) byHash.set(fp.sha512, [...(byHash.get(fp.sha512) ?? []), f]);
        }
        return { body, byHash };
      })();
      this.bodies.set(i, pending);
    }
    return pending;
  }

  private declared(): DonorCandidate[] {
    const { patient } = this.ctx;
    const seen = new Map<string, DonorCandidate>();
    for (const field of ['optionalDependencies', 'dependencies'] as const) {
      const deps: unknown = this.body.manifest[field];
      if (!deps || typeof deps !== 'object' || Array.isArray(deps)) continue;
      for (const name of Object.keys(deps).sort(compareText)) {
        const spec = (deps as Record<string, unknown>)[name];
        if (typeof spec !== 'string' || name === '' || name === this.body.name) continue;
        const resolved = this.ctx.resolveDependency(patient.id, name);
        const recorded = resolved && resolved.id !== patient.id && resolved.ledger && !resolved.ledger.link && resolved.ledger.name === name ? resolved.ledger.version : undefined;
        for (const version of [recorded, pinnedVersion(spec)]) {
          if (!version || seen.has(`${name}@${version}`)) continue;
          const candidate: DonorCandidate = { name, version, field, spec };
          if (version === recorded && resolved) candidate.installedAt = resolved.id;
          seen.set(`${name}@${version}`, candidate);
        }
      }
    }
    const tier = (c: DonorCandidate): number => (c.installedAt !== undefined ? 0 : namesThisHost(c.name) ? 1 : 2);
    return [...seen.values()]
      .sort((a, b) => tier(a) - tier(b) || compareText(a.name, b.name) || compareText(a.version, b.version))
      .slice(0, MAX_DONORS);
  }
}

// ───────────────────────────── the autopsy ─────────────────────────────

/** How an added file is judged. */
type AddedVerdict =
  | { kind: 'critical'; reason?: string }
  | { kind: 'grown'; note?: string }
  | { kind: 'data'; note?: string }
  | { kind: 'transplant'; match: DonorMatch };

/** Evidence for one finding, gathered after every verdict is in. */
interface EvidenceJob {
  finding: Finding;
  run(): void;
}

/** One examination of one installed body against its true body. */
class Autopsy {
  private readonly symlinks: Set<string>;
  private readonly special: Set<string>;
  private readonly bins: Set<string>;
  private readonly installScripts: string[];
  private readonly shape: PublishedShape;
  private readonly donors: DonorSearch;
  private readonly evidence: EvidenceJob[] = [];

  constructor(
    private readonly ctx: ExamContext,
    private readonly body: Body,
    private readonly installed: InstalledBody,
  ) {
    this.symlinks = new Set(installed.symlinks);
    this.special = new Set(installed.special);
    this.bins = binTargets(body.manifest, body.files.keys());
    this.installScripts = Object.keys(publishedInstallScripts(body.manifest, body.files));
    this.shape = publishedShape(body.files);
    this.donors = new DonorSearch(ctx, body);
  }

  /** Step 2: every true-body file. Returns how many matched byte for byte. */
  async examinePublishedFiles(findings: Finding[]): Promise<number> {
    const missing: string[] = [];
    const replacedDirs = new Map<string, { by: 'symlink' | 'special'; count: number }>();
    const changed: { file: string; expected: FileFingerprint; actual: FileFingerprint }[] = [];
    let matched = 0;
    for (const file of sortedKeys(this.body.files)) {
      const expected = this.body.files.get(file) as FileFingerprint;
      if (this.symlinks.has(file)) {
        findings.push(finding(ORGAN, 'FILE_REPLACED_BY_SYMLINK', `${printable(file)} is now a symlink`, { file, detail: `published as a regular file (sha512 ${shortHash(expected.sha512)}); the symlink is not followed` }));
        continue;
      }
      if (this.special.has(file)) {
        findings.push(
          finding(ORGAN, 'FILE_REPLACED_BY_SPECIAL', `${printable(file)} is now a FIFO, socket or device`, {
            file,
            detail: `published as a regular file (sha512 ${shortHash(expected.sha512)}); never opened: Node reads whatever another process feeds it`,
          }),
        );
        continue;
      }
      const replaced = this.replacedAncestor(file);
      if (replaced) {
        const entry = replacedDirs.get(replaced.dir) ?? { by: replaced.by, count: 0 };
        entry.count++;
        replacedDirs.set(replaced.dir, entry);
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
      changed.push({ file, expected, actual });
    }
    for (const { file, expected, actual } of changed) findings.push(await this.judgeChange(file, expected, actual));
    for (const [dir, { by, count }] of [...replacedDirs].sort(([a], [b]) => compareText(a, b))) {
      findings.push(
        by === 'symlink'
          ? finding(ORGAN, 'FILE_REPLACED_BY_SYMLINK', `${printable(dir)}/ is now a symlink, replacing ${plural(count, 'published file')}`, { file: dir, detail: 'the symlink is not followed; Node will load these files from wherever it points' })
          : finding(ORGAN, 'FILE_REPLACED_BY_SPECIAL', `${printable(dir)}/ is now a FIFO, socket or device, replacing ${plural(count, 'published file')}`, { file: dir, detail: 'never opened' }),
      );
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

  /** Step 3: every installed file, symlink and special file that is not in the true body. */
  async examineExtraFiles(findings: Finding[]): Promise<void> {
    const grown: string[] = [];
    const data: string[] = [];
    const extraLinks = this.installed.symlinks.filter((l) => this.isExtra(l));
    const extraSpecial = this.installed.special.filter((s) => this.isExtra(s));
    const extras = [...sortedKeys(this.installed.files).filter((f) => !this.body.files.has(f)), ...extraLinks, ...extraSpecial].sort(compareText);
    const links = new Set(extraLinks);
    const special = new Set(extraSpecial);
    for (const file of extras) {
      if (special.has(file)) {
        findings.push(finding(ORGAN, 'FILE_ADDED', `${printable(file)} stitched in as a FIFO, socket or device`, { file, detail: 'never opened: Node reads whatever another process feeds it' }));
        continue;
      }
      const isLink = links.has(file);
      if (!isLink && this.createdByPatch(file, findings)) continue;
      let verdict: AddedVerdict;
      try {
        verdict = await this.judgeAdded(file, isLink);
      } catch (err) {
        verdict = { kind: 'critical', reason: `could not be judged (${printable(errorText(err))})` };
      }
      const line = (note: string | undefined): string => (note ? `${file} (${note})` : file);
      if (verdict.kind === 'grown') grown.push(line(verdict.note));
      else if (verdict.kind === 'data') data.push(line(verdict.note));
      else if (verdict.kind === 'transplant') findings.push(this.transplantFinding(file, verdict.match, 'copied'));
      else findings.push(this.addedCode(file, isLink, verdict.reason));
    }
    if (grown.length > 0) {
      findings.push(
        finding(ORGAN, 'FILE_GROWN', `${plural(grown.length, 'file')} grown by the published ${this.installScripts.join('/')} script`, {
          detail: pathList(grown),
          ...(grown.length === 1 && extras.includes(grown[0] ?? '') ? { file: grown[0] } : {}),
        }),
      );
    }
    if (data.length > 0) {
      findings.push(
        finding(ORGAN, 'FILE_ADDED_DATA', data.length === 1 ? `${printable(data[0] ?? '')} added after publication (not code)` : `${plural(data.length, 'non-code file')} added after publication`, {
          detail: pathList(data),
          ...(data.length === 1 && extras.includes(data[0] ?? '') ? { file: data[0] } : {}),
        }),
      );
    }
  }

  /** Step 4: evidence for every finding that asked for it. Never throws; never changes a severity. */
  gatherEvidence(): void {
    for (const job of this.evidence) {
      try {
        job.run();
      } catch (err) {
        job.finding.detail = `${job.finding.detail ?? ''}\nevidence unavailable: ${printable(errorText(err))}`.trim();
      }
    }
  }

  // ───────────── published files that changed ─────────────

  /** A published file whose bytes differ: shebang fix → patch → transplant → FILE_MODIFIED. */
  private async judgeChange(file: string, expected: FileFingerprint, actual: FileFingerprint): Promise<Finding> {
    let explained: Finding | undefined;
    try {
      explained = await this.explainChange(file, expected, actual);
    } catch {
      explained = undefined;
    }
    if (explained) return explained;
    const modified = finding(ORGAN, 'FILE_MODIFIED', `${printable(file)} altered after publication`, { file, detail: hashChange(expected, actual) });
    this.evidence.push({ finding: modified, run: () => this.describeModified(modified, file, expected, actual) });
    return modified;
  }

  private async explainChange(file: string, expected: FileFingerprint, actual: FileFingerprint): Promise<Finding | undefined> {
    const patches = patchesFor(this.ctx, file);
    const readable = expected.size <= READ_MAX_BYTES && actual.size <= READ_MAX_BYTES;
    if (readable && (this.bins.has(file) || patches.length > 0)) {
      const canonical = this.body.read(file);
      const disk = this.installed.read(file);
      if (canonical && disk) {
        if (this.bins.has(file) && npmBinShebangFix(canonical)?.equals(disk)) {
          return finding(ORGAN, 'NPM_BIN_SHEBANG_FIXED', `${printable(file)} hashbang line ending changed from CRLF to LF by npm`, { file, detail: 'npm bin-links rewrites "#!…\\r\\n" to "#!…\\n" in bin targets; nothing else changed' });
        }
        const applied = explainByPatch(canonical, disk, patches);
        if (applied) {
          const patched = finding(ORGAN, 'PATCHED', `${printable(file)} changed exactly as ${patchNames(this.ctx, applied)} says`, { file });
          this.evidence.push({ finding: patched, run: () => this.describePatched(patched, file) });
          return patched;
        }
      }
    }
    return this.transplantFor(file, actual);
  }

  /**
   * Requirement 1.7: a package with a published install script may replace a
   * published bin target or native binary with a byte-identical file of a
   * dependency its true body declares, as esbuild's postinstall hard-links
   * (or, when npm skipped the optional package, downloads and copies)
   * @esbuild/<platform>/bin/esbuild over bin/esbuild. JavaScript and
   * package.json files are never transplants, on either side.
   */
  private async transplantFor(file: string, actual: FileFingerprint): Promise<Finding | undefined> {
    if (this.installScripts.length === 0 || !transplantable(file) || !(this.bins.has(file) || isNativeFile(file))) return undefined;
    const match = await this.donors.find(actual.sha512, transplantable);
    return match ? this.transplantFinding(file, match, 'transplanted') : undefined;
  }

  private transplantFinding(file: string, match: DonorMatch, verb: 'transplanted' | 'copied'): Finding {
    const { donor, file: donorFile } = match;
    const donorName = `${donor.name}@${donor.version}`;
    const scripts = publishedInstallScripts(this.body.manifest, this.body.files);
    const scriptText = this.installScripts.map((s) => `${s} (\`${printable(clipText(scripts[s] ?? '', 200))}\`)`).join(', ');
    const fp = this.installed.files.get(file) ?? installedFingerprint(this.ctx.patient, file);
    const action = verb === 'transplanted' ? `replaced ${printable(file)} with` : `wrote ${printable(file)} as`;
    return finding(ORGAN, 'TRANSPLANT', `${printable(file)} ${verb} from ${printable(donorName)} by the published ${this.installScripts.join('/')} script`, {
      file,
      detail: [
        `${printable(this.body.name)}'s published ${scriptText} ${action} a copy of ${printable(donorFile)} from ${printable(donorName)}, as esbuild-style installers do (a hard link, or a download when npm skipped the optional package).`,
        `${printable(donor.name)} is declared in the published ${donor.field} (${printable(JSON.stringify(clipText(donor.spec, 100)))})${donor.installedAt ? `; npm installed it at ${printable(donor.installedAt)}` : '; npm did not install it'}.`,
        `The file is byte-identical to ${printable(donorFile)} in the verified true body of ${printable(donorName)}${fp ? ` (sha512 ${shortHash(fp.sha512)})` : ''}.`,
      ].join('\n'),
    });
  }

  // ───────────── files that were added ─────────────

  /** A file not in the true body, created exactly as a patch-package patch says. */
  private createdByPatch(file: string, findings: Finding[]): boolean {
    const patches = patchesFor(this.ctx, file);
    const size = this.installed.files.get(file)?.size;
    if (patches.length === 0 || size === undefined || size > READ_MAX_BYTES) return false;
    const bytes = this.installed.read(file);
    const creating = bytes && explainByPatch(undefined, bytes, patches);
    if (!creating) return false;
    findings.push(finding(ORGAN, 'PATCHED', `${printable(file)} created exactly as ${patchNames(this.ctx, creating)} says`, { file }));
    return true;
  }

  /**
   * Requirements 1.2, 1.3: is an added file code, data, or grown by a
   * published install script? An install script only excuses files in a
   * folder the true body does not have (build/, prebuilds/linux-x64/…); in a
   * published folder, only data, verified copies of a published native binary
   * (its own or a declared dependency's) and, where no published binary sits,
   * files whose content is a native executable (Prisma's engines in the
   * package root). Never a package.json, never a file Node would resolve in
   * place of published code (or of a published module that is gone), never
   * JavaScript or an extension-less script beside published files, never a
   * build/Release addon node-gyp-build would load before a published prebuild.
   */
  private async judgeAdded(file: string, isLink: boolean): Promise<AddedVerdict> {
    if (isManifestFile(file)) return { kind: 'critical', reason: 'a package.json at any depth tells Node where this folder\'s code is (main, exports, type)' };
    const shadow = resolutionShadow(file, this.shape) ?? this.answersMissingModule(file);
    if (shadow) return { kind: 'critical', reason: shadow };
    const dir = dirOf(file);
    const where = dir === '' ? 'the package root' : `${dir}/`;
    if (this.installScripts.length > 0) {
      const preempted = this.preemptsPrebuild(file);
      if (preempted) return { kind: 'critical', reason: preempted };
      if (!this.shape.dirs.has(dir)) return { kind: 'grown' };
      if (isScriptFile(file)) return { kind: 'critical', reason: `JavaScript added to ${where}, a folder the true body already has: install scripts grow files in folders of their own` };
      const inert = isInertFile(file) || isPythonCacheOf(file, this.body.files);
      if (inert && (isLink || !looksExecutable(this.head(file)))) return { kind: 'grown' };
      // Build-tool code (.gypi, .sh, .py…) is what install scripts write (cpu-features' buildcheck.gypi); Node never resolves it.
      if (isCodeLike(file) && !isNativeFile(file)) return { kind: 'grown' };
      // Anything else Node could load by exact path, written beside published files: only a copy
      // of one of the package's own published binaries, of a declared dependency's (esbuild's
      // lib/downloaded-*), or, where no published binary sits, a native executable an installer
      // downloaded (Prisma's engines).
      if (!isLink) {
        const fp = this.installed.files.get(file);
        const own = fp && this.ownCopy(fp.sha512);
        if (own) return { kind: 'grown', note: `copy of published ${own}` };
        const match = fp && (await this.donors.find(fp.sha512, transplantable));
        if (match) return { kind: 'transplant', match };
        if (!this.shape.nativeDirs.has(dir) && looksNative(this.head(file))) return { kind: 'grown', note: 'native executable' };
      }
      if (this.shape.nativeDirs.has(dir)) {
        return { kind: 'critical', reason: `a native binary added beside the published ones in ${where}, where native loaders such as node-gyp-build choose one by name` };
      }
      return {
        kind: 'critical',
        reason: inert
          ? `a hashbang script or native executable under a data-like name in ${where}`
          : isNativeFile(file)
            ? `a native-named file in ${where} that is not a native binary`
            : `${isBareFile(file) ? 'an extension-less file' : 'a file of no inert kind'} in ${where} that is not a native executable: Node loads it as JavaScript whenever its exact path is required`,
      };
    }
    if (isPythonCacheOf(file, this.body.files)) return this.dataUnlessExecutable(file, isLink, 'Python bytecode cache of a published .py');
    if (isInertFile(file)) return this.dataUnlessExecutable(file, isLink);
    if (isCodeLike(file)) return { kind: 'critical' };
    if (isBareFile(file)) return { kind: 'critical', reason: 'an extension-less file: Node loads it whenever its exact path is required' };
    return { kind: 'critical', reason: 'not one of the inert kinds (documentation, images, fonts, styles, type declarations, source maps, plain data)' };
  }

  /**
   * Requirement 1.3: node-gyp-build loads the first `*.node` in build/Release
   * (then build/Debug) before any prebuild. When the package's install script
   * is node-gyp-build and the true body publishes a prebuild it would pick on
   * this machine, that install loads the prebuild and builds nothing, so a
   * native binary in build/Release is not its output: it preempts the
   * published prebuild.
   */
  private preemptsPrebuild(file: string): string | undefined {
    const m = /^((?:[^/]+\/)*)build\/(?:Release|Debug)\/[^/]+\.node$/.exec(file);
    if (!m) return undefined;
    if (!runsNodeGypBuild(publishedInstallScripts(this.body.manifest, this.body.files))) return undefined;
    const prebuild = hostPrebuild(this.body.files.keys(), m[1] ?? '');
    if (!prebuild) return undefined;
    const { platform, arch } = prebuildHost();
    return `node-gyp-build loads it before the published prebuild ${prebuild}, which suits ${platform}-${arch}: the published install script builds nothing here unless forced to build from source`;
  }

  /** Data by name, unless its first bytes say it is a hashbang script or a native executable. */
  private dataUnlessExecutable(file: string, isLink: boolean, note?: string): AddedVerdict {
    const size = this.installed.files.get(file)?.size;
    const bytes = !isLink && size !== undefined && size <= READ_MAX_BYTES ? this.installed.read(file) : undefined;
    if (looksExecutable(bytes)) return { kind: 'critical', reason: 'a hashbang script or native executable under a data-like name' };
    return note ? { kind: 'data', note } : { kind: 'data' };
  }

  /** The first published native binary (sorted) with these bytes, when the install script copied one of the package's own (electron-winstaller's vendor/7z-x64.exe → vendor/7z.exe). */
  private ownCopy(sha512: string): string | undefined {
    for (const f of sortedKeys(this.body.files)) {
      if (this.body.files.get(f)?.sha512 === sha512 && transplantable(f) && looksNative(this.body.read(f)?.subarray(0, 8))) return f;
    }
    return undefined;
  }

  /**
   * A file in a folder the true body lacks, where that folder now answers a
   * request for published code: Node resolves require('./lib/util') to
   * lib/util.js first and to the folder lib/util/ only when lib/util.js is
   * gone. A deleted module plus a "grown" folder of the same name is a hijack.
   */
  private answersMissingModule(file: string): string | undefined {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join('/');
      if (this.shape.dirs.has(folder)) continue;
      for (const ext of ['.js', '.json', '.node']) {
        const module = `${folder}${ext}`;
        if (this.body.files.has(module) && !this.installed.files.has(module)) {
          return `it sits in ${folder}/, which answers require('./${folder}') now that the published ${module} is gone`;
        }
      }
      return undefined;
    }
    return undefined;
  }

  /** The first bytes of an installed file, for a content sniff (never more than SNIFF_MAX_BYTES read). */
  private head(file: string): Buffer | undefined {
    const size = this.installed.files.get(file)?.size;
    if (size === undefined || size > SNIFF_MAX_BYTES) return undefined;
    return this.installed.read(file)?.subarray(0, 16);
  }

  private addedCode(file: string, isLink: boolean, reason: string | undefined): Finding {
    if (isLink) {
      return finding(ORGAN, 'FILE_ADDED', `${printable(file)} stitched in as a symlink`, {
        file,
        detail: [reason ? printable(reason) : 'a symlink with a code-like name', 'the symlink is not followed'].join('; '),
      });
    }
    const added = finding(ORGAN, 'FILE_ADDED', `${printable(file)} stitched in after publication`, { file, ...(reason ? { detail: printable(reason) } : {}) });
    this.evidence.push({ finding: added, run: () => this.describeAdded(added, file, reason) });
    return added;
  }

  /** Not in the true body: an extra symlink or special file (one that replaced a published folder is reported there). */
  private isExtra(entry: string): boolean {
    return !this.body.files.has(entry) && !this.shape.dirs.has(entry) && !entry.startsWith('node_modules/') && entry !== 'node_modules';
  }

  private replacedAncestor(file: string): { dir: string; by: 'symlink' | 'special' } | undefined {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (this.symlinks.has(dir)) return { dir, by: 'symlink' };
      if (this.special.has(dir)) return { dir, by: 'special' };
    }
    return undefined;
  }

  // ───────────── evidence (bounded, after every verdict) ─────────────

  private describeModified(f: Finding, file: string, expected: FileFingerprint, actual: FileFingerprint): void {
    const name = printable(file);
    const hashes = hashChange(expected, actual);
    const twin = this.donorDiskTwin(actual.sha512);
    const withTwin = (detail: string): string =>
      twin ? `${detail}\nnot a transplant: the same bytes sit at ${printable(twin)}, but they match no verified dependency body` : detail;
    if (expected.size > DIFF_MAX_BYTES || actual.size > DIFF_MAX_BYTES) {
      f.message = `${name} altered after publication (${expected.size} → ${actual.size} bytes)`;
      f.detail = withTwin(`diff omitted: file too large (${Math.max(expected.size, actual.size)} bytes)\n${hashes}`);
      return;
    }
    const canonical = this.body.read(file);
    const disk = this.installed.read(file);
    if (!canonical || !disk) {
      f.detail = withTwin(`${hashes}\n(content unreadable for a line diff)`);
      return;
    }
    if (!isProbablyText(canonical) || !isProbablyText(disk)) {
      f.message = `${name} altered after publication (binary)`;
      f.detail = withTwin(`binary content changed (${expected.size} → ${actual.size} bytes)\n${hashes}`);
      return;
    }
    const tooLarge = tooLargeToDiff(canonical, disk);
    if (tooLarge) {
      f.message = `${name} altered after publication (${expected.size} → ${actual.size} bytes)`;
      f.detail = withTwin(`diff omitted: ${tooLarge}\n${hashes}`);
      return;
    }
    const before = canonical.toString('utf8');
    const after = disk.toString('utf8');
    const diff = lineDiffExcerpt(before, after);
    if (diff.added === 0 && diff.removed === 0) {
      f.message = `${name} altered after publication (final newline only)`;
      f.detail = withTwin('only the newline at the end of the file changed');
      return;
    }
    const json = file.endsWith('.json') ? jsonChanges(before, after) : undefined;
    if (json && diff.added + diff.removed > 2 * json.count + 2) {
      // A rewritten JSON file (e.g. reformatted while a script was stitched in): show what changed, not every line.
      f.message = `${name} altered after publication (${json.summary})`;
      f.detail = withTwin(json.excerpt);
      return;
    }
    f.message = `${name} altered after publication (+${diff.added} −${diff.removed})`;
    f.detail = withTwin(diff.excerpt);
  }

  private describePatched(f: Finding, file: string): void {
    const canonical = this.body.read(file);
    const disk = this.installed.read(file);
    if (!canonical || !disk || tooLargeToDiff(canonical, disk) || !isProbablyText(canonical) || !isProbablyText(disk)) return;
    const { excerpt } = lineDiffExcerpt(canonical.toString('utf8'), disk.toString('utf8'));
    if (excerpt !== '') f.detail = excerpt;
  }

  private describeAdded(f: Finding, file: string, reason: string | undefined): void {
    const fp = this.installed.files.get(file);
    const lead = reason ? `${printable(reason)}\n` : '';
    if (fp && fp.size > DIFF_MAX_BYTES) {
      f.detail = `${lead}${fp.size} bytes, sha512 ${shortHash(fp.sha512)}; excerpt omitted: file too large`;
      return;
    }
    const content = this.installed.read(file) ?? Buffer.alloc(0);
    const excerpt = isProbablyText(content) && !tooLargeToDiff(content)
      ? addedFileExcerpt(content.toString('utf8'))
      : `binary file, ${content.length} bytes, sha512 ${shortHash(fp?.sha512 ?? '')}`;
    f.detail = `${lead}${excerpt}`;
  }

  /**
   * When a changed file of a package with install scripts equals a file of a
   * declared dependency's DISK copy (a hard link was written through, both
   * were replaced, or a stray folder poses as the dependency), say so: it is
   * evidence, never an explanation.
   */
  private donorDiskTwin(sha512: string): string | undefined {
    if (this.installScripts.length === 0) return undefined;
    const seen = new Set<string>();
    for (const donor of this.donors.list()) {
      const patient = this.ctx.resolveDependency(this.ctx.patient.id, donor.name);
      if (!patient || patient.id === this.ctx.patient.id || seen.has(patient.id)) continue;
      seen.add(patient.id);
      const files = patient.installed?.files;
      if (!files) continue;
      for (const f of sortedKeys(files)) if (files.get(f)?.sha512 === sha512) return `${patient.id}/${f}`;
    }
    return undefined;
  }
}

/** Neither JavaScript nor a package.json: the only kinds an install script may copy from a donor. */
function transplantable(file: string): boolean {
  return !isScriptFile(file) && !isManifestFile(file) && !file.endsWith('.json');
}

function hashChange(expected: FileFingerprint, actual: FileFingerprint): string {
  return `sha512 ${shortHash(expected.sha512)} → ${shortHash(actual.sha512)}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message || err.name : String(err);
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
