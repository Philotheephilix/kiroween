import { existsSync, lstatSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { ancestorIds, defineExaminer, finding, printable, trueBodyOf } from '../crew/shared.js';
import { GateError } from '../gate.js';
import { sriOf } from '../sri.js';
import type { ExamContext, Examiner, Finding, InstalledBody, LedgerEntry, Patient, ScanResult, SealReference, Verdict } from '../types.js';
import { VERSION } from '../version.js';

/**
 * The seal (.kiro/specs/post-mortem, Requirement 2): a snapshot of every
 * installed package taken right after a trusted install, and a consultant
 * that holds node_modules to it later (`depguard scan --against seal.json`).
 *
 * The crew compares node_modules with what was published. The seal compares
 * it with what was installed, so it still has something to say where no
 * published body exists (git dependencies, private registries, an offline
 * cache miss) and about what the crew does not compare (executable bits).
 * It can only condemn: a body the crew could not verify stays UNKNOWN.
 *
 * The seal file carries a sha512 digest of its own canonical content. A hand
 * edit that does not recompute it is refused, and `--seal-digest` pins the
 * digest itself, so a seal cannot be quietly rewritten together with
 * node_modules.
 */

export const SEAL_FORMAT = 'dependency-guard-seal/1';
export const DEFAULT_SEAL_FILE = 'depguard.seal.json';
/** Hex characters of a file's sha512 kept per file: enough to name the changed file; the package digest is the proof. */
const SHORT_HASH = 16;
/** Largest seal file read (a seal of a very large monorepo is a few MiB). */
const MAX_SEAL_BYTES = 256 * 1024 ** 2;
const LISTED_PATHS = 10;

/** One installed package as sealed. */
export interface SealedPackage {
  name: string;
  version: string;
  /** The verdict when sealed (ALIVE or UNKNOWN: a MONSTER is never sealed). */
  verdict: Verdict;
  /** sha512 SRI over the package's canonical listing (files, sizes, executable bits, links, special files). */
  digest: string;
  /** Package-relative path → the first 16 hex characters of its sha512. */
  files: Record<string, string>;
  /** Regular files with an executable bit. */
  executable: string[];
  /** Symbolic link → its stored target (never followed). */
  links: Record<string, string>;
  /** FIFOs, sockets and devices. */
  special: string[];
}

export interface SealFile {
  format: typeof SEAL_FORMAT;
  tool: string;
  sealedAt: string;
  /** Lockfile name, relative to the project root. */
  lockfile: string;
  /** sha512 SRI of the lockfile bytes when sealed. */
  lockfileIntegrity: string;
  /** Install path (e.g. node_modules/is-odd) → package. */
  packages: Record<string, SealedPackage>;
  /** sha512 SRI of the canonical JSON of every other field. */
  digest: string;
}

// ───────────────────────────── snapshots ─────────────────────────────

/** What the seal records of one installed body: the crew's own fingerprints, plus modes and link targets. */
export interface Snapshot {
  files: Map<string, { sha512: string; size: number; executable: boolean }>;
  links: Map<string, string>;
  special: string[];
}

function isExecutable(file: string): boolean {
  if (process.platform === 'win32') return false;
  try {
    const stat = lstatSync(file);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function linkTarget(file: string): string {
  try {
    return readlinkSync(file);
  } catch {
    return '';
  }
}

/** Snapshot of the body the crew just examined (its fingerprints are reused, never recomputed). */
export function snapshotOf(installed: InstalledBody): Snapshot {
  const at = (rel: string): string => path.join(installed.dir, ...rel.split('/'));
  const files = new Map<string, { sha512: string; size: number; executable: boolean }>();
  for (const [rel, fp] of installed.files) files.set(rel, { sha512: fp.sha512, size: fp.size, executable: isExecutable(at(rel)) });
  const links = new Map<string, string>();
  for (const rel of installed.symlinks) links.set(rel, linkTarget(at(rel)));
  return { files, links, special: [...installed.special].sort(compareText) };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The canonical listing a package digest is taken over: one line per entry, sorted. */
function listing(s: Snapshot): string {
  const lines: string[] = [];
  for (const [rel, f] of s.files) lines.push(`F\t${rel}\t${f.sha512}\t${f.size}\t${f.executable ? 'x' : '-'}`);
  for (const [rel, target] of s.links) lines.push(`L\t${rel}\t${target}`);
  for (const rel of s.special) lines.push(`S\t${rel}`);
  return `${lines.sort(compareText).join('\n')}\n`;
}

export function packageDigest(s: Snapshot): string {
  return sriOf(Buffer.from(listing(s), 'utf8'));
}

/** An own, enumerable property even for a file named `__proto__` (plain assignment would drop it). */
function put(record: Record<string, string>, key: string, value: string): void {
  Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
}

export function sealPackage(name: string, version: string, verdict: Verdict, s: Snapshot): SealedPackage {
  const files: Record<string, string> = {};
  const executable: string[] = [];
  for (const rel of [...s.files.keys()].sort(compareText)) {
    const f = s.files.get(rel) as { sha512: string; executable: boolean };
    put(files, rel, f.sha512.slice(0, SHORT_HASH));
    if (f.executable) executable.push(rel);
  }
  const links: Record<string, string> = {};
  for (const rel of [...s.links.keys()].sort(compareText)) put(links, rel, s.links.get(rel) as string);
  return { name, version, verdict, digest: packageDigest(s), files, executable, links, special: s.special };
}

// ───────────────────────────── the seal file ─────────────────────────────

/** JSON with object keys sorted at every depth: the same seal always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort(compareText);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function sealDigest(seal: Omit<SealFile, 'digest'>): string {
  const { digest: _ignored, ...content } = seal as SealFile;
  return sriOf(Buffer.from(canonicalJson(content), 'utf8'));
}

/** Builds the seal of a scan from the bodies the crew examined. Throws GateError for a MONSTER (or, strict, an UNKNOWN). */
export function buildSeal(result: ScanResult, snapshots: ReadonlyMap<string, Snapshot>, now = new Date()): SealFile {
  const packages: Record<string, SealedPackage> = {};
  for (const r of [...result.patients].sort((a, b) => compareText(a.id, b.id))) {
    const snapshot = snapshots.get(r.id);
    if (!snapshot) continue;
    packages[r.id] = sealPackage(r.name, r.version, r.verdict, snapshot);
  }
  const content: Omit<SealFile, 'digest'> = {
    format: SEAL_FORMAT,
    tool: `dependency-guard@${VERSION}`,
    sealedAt: now.toISOString(),
    lockfile: path.basename(result.lockfile),
    lockfileIntegrity: sriOf(readFileSync(result.lockfile)),
    packages,
  };
  return { ...content, digest: sealDigest(content) };
}

/**
 * Writes through a temporary file and a rename, so a reader never sees half a file; the temporary file
 * never stays behind. A descriptor path (/dev/stdout, /dev/fd/3) is written to the descriptor itself, and a path that leads to a
 * device or a pipe is written in place, where a rename would fail or replace the descriptor's link. A symlink to a file is replaced, never written through: it could
 * point anywhere, node_modules included.
 */
export function writeAtomic(file: string, text: string): void {
  if (isDescriptorPath(file)) {
    // Written to this process's own descriptor, at its offset: reopening it would truncate a redirected file
    // (`> out.json`, after the human report) or write where later output then overwrites it.
    // A socket cannot be reopened at all, so the descriptor is always written itself when it is ours.
    const fd = ownDescriptor(file);
    if (fd !== undefined) writeToDescriptor(fd, text);
    else writeFileSync(file, text, { flag: 'a' });
    return;
  }
  if (isDeviceOrPipe(file)) {
    writeFileSync(file, text);
    return;
  }
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    // Say what the user can fix, about the file they named, never the temp file's name.
    const folder = path.dirname(file);
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !existsSync(folder)) throw new Error(`the folder ${folder} does not exist`);
    if (error instanceof Error) error.message = error.message.replaceAll(temp, file);
    throw error;
  }
}

const PROC_FD = /^\/proc\/(?:self|thread-self|(\d+))(?:\/task\/\d+)?\/fd\/(\d+)$/;

/** /dev/stdout, /dev/fd/N, /proc/self/fd/N (and thread-self, task/T): links to whatever a descriptor is, a regular file too when output is redirected. */
export function isDescriptorPath(file: string): boolean {
  if (process.platform === 'win32') return false;
  const resolved = path.resolve(file);
  return /^\/dev\/(?:stdout|stderr|fd\/\d+)$/.test(resolved) || PROC_FD.test(resolved);
}

function ownDescriptor(file: string): number | undefined {
  const resolved = path.resolve(file);
  if (resolved === '/dev/stdout') return 1;
  if (resolved === '/dev/stderr') return 2;
  const dev = /^\/dev\/fd\/(\d+)$/.exec(resolved);
  if (dev) return Number(dev[1]);
  const proc = PROC_FD.exec(resolved);
  if (!proc || (proc[1] !== undefined && Number(proc[1]) !== process.pid)) return undefined;
  return Number(proc[2]);
}

/** Writes all of `text` at the descriptor's own offset, waiting out EAGAIN: Node keeps its end of a pipe or socket non-blocking. */
function writeToDescriptor(fd: number, text: string): void {
  const bytes = Buffer.from(text);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  let waited = 0;
  for (let at = 0; at < bytes.length; ) {
    try {
      at += writeSync(fd, bytes, at, bytes.length - at);
      waited = 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN' || waited >= 60_000) throw error;
      Atomics.wait(pause, 0, 0, 10);
      waited += 10;
    }
  }
}

function isDeviceOrPipe(file: string): boolean {
  try {
    const target = statSync(file);
    return !target.isFile() && !target.isDirectory();
  } catch {
    return false;
  }
}

/** Writes the seal atomically (temp file, then rename), pretty-printed for review in a pull request. */
export function writeSeal(file: string, seal: SealFile): void {
  // Readable order on disk (the digest is taken over the canonical form, so order never matters to it).
  const packages: Record<string, SealedPackage> = {};
  for (const id of Object.keys(seal.packages).sort(compareText)) {
    const p = seal.packages[id] as SealedPackage;
    packages[id] = { name: p.name, version: p.version, verdict: p.verdict, digest: p.digest, executable: p.executable, links: p.links, special: p.special, files: p.files };
  }
  const ordered: SealFile = {
    format: seal.format,
    tool: seal.tool,
    sealedAt: seal.sealedAt,
    lockfile: seal.lockfile,
    lockfileIntegrity: seal.lockfileIntegrity,
    digest: seal.digest,
    packages,
  };
  writeAtomic(file, `${JSON.stringify(ordered, null, 2)}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((v) => typeof v === 'string');
}

function validPackage(value: unknown): value is SealedPackage {
  if (!isRecord(value)) return false;
  return (
    typeof value['name'] === 'string' &&
    typeof value['version'] === 'string' &&
    (value['verdict'] === 'ALIVE' || value['verdict'] === 'UNKNOWN') &&
    typeof value['digest'] === 'string' &&
    isStringRecord(value['files']) &&
    isStringArray(value['executable']) &&
    isStringRecord(value['links']) &&
    isStringArray(value['special'])
  );
}

/**
 * Reads and verifies a seal file. Refuses (GateError) a file that is not a
 * seal, was edited without recomputing its digest, or does not carry the
 * digest `--seal-digest` pins.
 */
export function readSeal(file: string, pinned?: string): SealFile {
  let text: string;
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) throw new GateError(`--against ${file} is not a regular file`);
    if (stat.size > MAX_SEAL_BYTES) throw new GateError(`--against ${file} is larger than ${MAX_SEAL_BYTES / 1024 ** 2} MiB; not a seal`);
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error instanceof GateError) throw error;
    throw new GateError(`cannot read the seal ${file}: ${(error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file (create one with `depguard seal`)' : (error as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new GateError(`${file} is not a seal: not valid JSON`);
  }
  if (!isRecord(json) || json['format'] !== SEAL_FORMAT) {
    throw new GateError(`${file} is not a Dependency Guard seal (expected "format": "${SEAL_FORMAT}")`);
  }
  const ok =
    typeof json['tool'] === 'string' &&
    typeof json['sealedAt'] === 'string' &&
    typeof json['lockfile'] === 'string' &&
    typeof json['lockfileIntegrity'] === 'string' &&
    typeof json['digest'] === 'string' &&
    isRecord(json['packages']) &&
    Object.values(json['packages']).every(validPackage);
  if (!ok) throw new GateError(`${file} is not a valid seal: a field is missing or has the wrong type`);
  const seal = json as unknown as SealFile;
  const actual = sealDigest(seal);
  if (actual !== seal.digest) {
    throw new GateError(`the seal ${file} was changed after it was made (its digest no longer matches its content); restore it from a trusted commit, or reseal after a trusted install`);
  }
  if (pinned !== undefined && pinned !== seal.digest) {
    throw new GateError(`the seal ${file} is not the pinned one: --seal-digest ${pinned}, but the file's digest is ${seal.digest}`);
  }
  return seal;
}

/** What a ScanResult says about the seal it was held to. */
export function sealReference(file: string, seal: SealFile, root: string): SealReference {
  let lockfileChanged = true;
  try {
    lockfileChanged = sriOf(readFileSync(path.join(root, seal.lockfile))) !== seal.lockfileIntegrity;
  } catch {
    // An unreadable lockfile has certainly changed.
  }
  return { file, digest: seal.digest, sealedAt: seal.sealedAt, packages: Object.keys(seal.packages).length, lockfileChanged };
}

// ───────────────────────────── consultants ─────────────────────────────

/** The day a seal was made, for one-line summaries. */
function day(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}/.exec(iso)?.[0] ?? iso;
}

interface SealDiff {
  changed: string[];
  added: string[];
  removed: string[];
  modes: string[];
}

export function compareWithSeal(sealed: SealedPackage, now: Snapshot): SealDiff {
  const diff: SealDiff = { changed: [], added: [], removed: [], modes: [] };
  const exec = new Set(sealed.executable);
  for (const [rel, f] of now.files) {
    const short = Object.hasOwn(sealed.files, rel) ? sealed.files[rel] : undefined;
    if (short === undefined) diff.added.push(rel);
    else if (short !== f.sha512.slice(0, SHORT_HASH)) diff.changed.push(rel);
    else if (exec.has(rel) !== f.executable) diff.modes.push(rel);
  }
  for (const rel of Object.keys(sealed.files)) if (!now.files.has(rel)) diff.removed.push(rel);
  for (const [rel, target] of now.links) {
    const was = Object.hasOwn(sealed.links, rel) ? sealed.links[rel] : undefined;
    if (was === undefined) diff.added.push(`${rel} -> ${target}`);
    else if (was !== target) diff.changed.push(`${rel} -> ${target} (sealed: -> ${was})`);
  }
  for (const rel of Object.keys(sealed.links)) if (!now.links.has(rel)) diff.removed.push(rel);
  const special = new Set(sealed.special);
  for (const rel of now.special) if (!special.has(rel)) diff.added.push(rel);
  for (const rel of sealed.special) if (!now.special.includes(rel)) diff.removed.push(rel);
  for (const list of Object.values(diff)) list.sort(compareText);
  return diff;
}

function evidence(diff: SealDiff): string {
  const lines = [
    ...diff.changed.map((p) => `~ ${printable(p)}`),
    ...diff.added.map((p) => `+ ${printable(p)}`),
    ...diff.removed.map((p) => `- ${printable(p)}`),
  ];
  const shown = lines.slice(0, LISTED_PATHS);
  if (lines.length > LISTED_PATHS) shown.push(`… and ${lines.length - LISTED_PATHS} more`);
  return shown.join('\n');
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** The consultant behind `--against`: holds every installed package to the seal. */
export function sealExaminer(seal: SealFile): Examiner {
  const sealedOn = day(seal.sealedAt);
  return defineExaminer('seal', 'Seal', async (ctx) => {
    const { patient } = ctx;
    if (patient.anomaly || !patient.installed) return { examined: false, summary: 'nothing installed here to hold to the seal', findings: [] };
    const sealed = Object.hasOwn(seal.packages, patient.id) ? seal.packages[patient.id] : undefined;
    if (!sealed) {
      return {
        examined: false,
        summary: `not in the seal of ${sealedOn}`,
        findings: [finding('seal', 'SEAL_UNSEALED', `${printable(patient.id)} was installed after the seal of ${sealedOn}`)],
      };
    }
    if (sealed.name !== patient.name || sealed.version !== patient.version) {
      const was = `${sealed.name}@${sealed.version}`;
      // With no published body at all, the seal is the only check: a changed lockfile entry must not excuse
      // changed files, or bumping its version would hide any edit. A body that only could not be fetched this
      // run (offline, a network failure, a private registry depguard cannot sign in to) is just stale.
      const truth = await trueBodyOf(ctx);
      if (!truth.body && hasNoPublishedBody(ctx)) {
        const now = snapshotOf(patient.installed);
        const diff = compareWithSeal(sealed, now);
        const changed = diff.changed.length + diff.added.length + diff.removed.length;
        if (changed > 0 || packageDigest(now) !== sealed.digest) {
          return {
            examined: true,
            summary: `changed since the seal of ${sealedOn}, with nothing else to verify it`,
            findings: [
              finding('seal', 'SEAL_BROKEN', `${changed > 0 ? `${changed} file${changed === 1 ? '' : 's'}` : 'files'} changed since the seal of ${sealedOn}, which records ${printable(was)} here; no published body can vouch for ${printable(`${patient.name}@${patient.version}`)}, so seal again after a trusted install`, { detail: evidence(diff) }),
            ],
          };
        }
      }
      return {
        examined: false,
        summary: `sealed as ${printable(was)}; not comparable`,
        findings: [finding('seal', 'SEAL_STALE', `the seal of ${sealedOn} records ${printable(was)} here, not ${printable(`${patient.name}@${patient.version}`)}`)],
      };
    }
    const now = snapshotOf(patient.installed);
    if (packageDigest(now) === sealed.digest) {
      return { examined: true, summary: `matches the seal of ${sealedOn}`, findings: [finding('seal', 'SEAL_INTACT', `matches the seal of ${sealedOn}`)] };
    }
    const diff = compareWithSeal(sealed, now);
    const content = diff.changed.length + diff.added.length + diff.removed.length;
    const findings: Finding[] = [];
    if (content > 0) {
      const parts = [
        diff.changed.length > 0 ? `${diff.changed.length} changed` : '',
        diff.added.length > 0 ? `${diff.added.length} added` : '',
        diff.removed.length > 0 ? `${diff.removed.length} removed` : '',
      ].filter((p) => p !== '');
      findings.push(finding('seal', 'SEAL_BROKEN', `broken since the seal of ${sealedOn}: ${parts.join(', ')}`, { detail: evidence(diff) }));
    } else if (diff.modes.length === 0) {
      // Same names, same short hashes, yet another digest: a collision of the short hashes. Still broken.
      findings.push(finding('seal', 'SEAL_BROKEN', `broken since the seal of ${sealedOn}: file contents changed`));
    }
    if (diff.modes.length > 0) {
      findings.push(
        finding('seal', 'SEAL_MODE_CHANGED', `${plural(diff.modes.length, 'executable bit')} changed since the seal of ${sealedOn}`, {
          detail: diff.modes.slice(0, LISTED_PATHS).map((p) => `~ ${printable(p)}`).join('\n'),
        }),
      );
    }
    const summary = content > 0 || diff.modes.length === 0 ? `broken since the seal of ${sealedOn}` : `executable bits changed since ${sealedOn}`;
    return { examined: true, summary, findings };
  });
}

/**
 * True when no published body exists for this version, as opposed to one that merely could not be fetched
 * (offline, a network failure, a private registry depguard does not sign in to):
 * - the lockfile names a git or file: source, or a link;
 * - the registry that was asked is the one the lockfile names (or none is named) and has no such version;
 * - for a bundled package, the same of the package whose tarball carries it, or that package is one of the
 *   project's own folders (a workspace), or no package carries it at all.
 */
function hasNoPublishedBody(ctx: ExamContext): boolean {
  const { patient } = ctx;
  const ownSource = (entry: LedgerEntry): boolean => entry.link === true || (entry.resolved !== undefined && !/^https?:\/\//i.test(entry.resolved));
  if (!patient.ledger) return ctx.reanimationError?.reason === 'NOT_FOUND';
  if (!patient.ledger.inBundle || patient.ledger.integrity) {
    return ownSource(patient.ledger) || (ctx.reanimationError?.reason === 'NOT_FOUND' && askedItsOwnRegistry(patient.ledger, ctx.registry?.registryUrl));
  }
  if (!ctx.patientAt) return false;
  // The nearest package above it that is not itself bundled is the one whose tarball carries it.
  for (const ancestor of ancestorIds(patient.id).reverse()) {
    if (!ancestor.startsWith('node_modules/') && !ancestor.includes('/node_modules/')) return true;
    const holder = ctx.patientAt(ancestor)?.ledger;
    if (holder && (!holder.inBundle || holder.integrity)) return ownSource(holder);
  }
  return true;
}

/** Whether a 404 from the configured registry speaks for this entry: it names no URL, registry.npmjs.org (which depguard maps to the configured registry), or the configured registry itself. */
function askedItsOwnRegistry(entry: LedgerEntry, registryUrl: string | undefined): boolean {
  if (entry.resolved === undefined) return true;
  if (/^https?:\/\/registry\.npmjs\.org\//i.test(entry.resolved)) return true;
  if (registryUrl === undefined) return false;
  try {
    return new URL(entry.resolved).origin === new URL(registryUrl).origin;
  } catch {
    return false;
  }
}

/**
 * The consultant behind `depguard seal`: records the body each organ just
 * examined, so the seal holds exactly what was verified (no second read).
 */
export function sealRecorder(): { examiner: Examiner; snapshots: Map<string, Snapshot> } {
  const snapshots = new Map<string, Snapshot>();
  const examiner = defineExaminer('seal', 'Seal', async ({ patient }: { patient: Patient }) => {
    if (patient.anomaly || !patient.installed) return { examined: false, summary: 'nothing installed here to seal', findings: [] };
    const snapshot = snapshotOf(patient.installed);
    snapshots.set(patient.id, snapshot);
    return { examined: false, summary: `${plural(snapshot.files.size, 'file')} read for the seal`, findings: [] };
  });
  return { examiner, snapshots };
}
