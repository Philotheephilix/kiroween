import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { defaultCacheDir } from './cache.js';
import { CREW } from './crew/index.js';
import { listInstalledPackages, listLinkedPackages, readInstalled } from './disk.js';
import { nameFromPath, readLedger } from './lockfile.js';
import { loadPatches } from './patches.js';
import type { LoadedPatches } from './patches.js';
import { bundledBody, locateBundle, reanimate, ReanimationError } from './reanimate.js';
import type { ReanimateTarget } from './reanimate.js';
import { createRegistryClient, defaultRegistry } from './registry.js';
import type {
  AbsentPackage,
  Body,
  ExamContext,
  Ledger,
  LedgerEntry,
  OrganReport,
  Patient,
  PatientResult,
  ReanimationFailure,
  RegistryClient,
  ScanEvent,
  ScanOptions,
  ScanResult,
  Verdict,
} from './types.js';
import { overallVerdict, patientVerdict, summarize } from './verdict.js';
import { VERSION } from './version.js';

/**
 * The orchestrator: ledger + disk → patients → reanimated true bodies → the
 * autopsy crew → one ScanResult. Requirement 1 of .kiro/specs/cli-and-ci.
 *
 * Bundled dependencies (ledger `inBundle` without integrity) are examined but
 * never reanimated on their own: their true body is the matching subtree of
 * the bundling package's tarball, which the crew carves out through bodyOf().
 */

export const DEFAULT_CONCURRENCY = 8;

// ───────────────────────────── planning ─────────────────────────────

/** A ledger key for an installed package (not a workspace source folder). */
function isModulePath(key: string): boolean {
  return key.startsWith('node_modules/') || key.includes('/node_modules/');
}

/** A relative POSIX path that stays inside the project root. */
function isSafeRelative(key: string): boolean {
  return key !== '' && !key.startsWith('/') && !/^[A-Za-z]:/.test(key) && key.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** Compares strings by code unit: deterministic across locales. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function matchesOnly(id: string, name: string, only: readonly string[] | undefined): boolean {
  return !only || only.length === 0 || only.includes(name) || only.includes(nameFromPath(id));
}

/** A bundled dependency with no integrity of its own: never reanimated standalone. */
export function isBundled(entry: LedgerEntry | undefined): boolean {
  return entry?.inBundle === true && !entry.integrity;
}

/**
 * Req 1.1: one patient per installed package, ledger-recorded or stray, sorted
 * by id. `link` entries are skipped. `installed` is populated later.
 */
export function planPatients(ledger: Ledger, installedIds: readonly string[], only?: readonly string[]): Patient[] {
  const entries = new Map(ledger.entries.map((e) => [e.path, e]));
  const patients: Patient[] = [];
  for (const id of [...new Set(installedIds)].sort(compareText)) {
    const entry = entries.get(id);
    if (entry?.link) continue;
    const patient: Patient = entry
      ? { id, name: entry.name, version: entry.version, ledger: entry }
      : { id, name: nameFromPath(id), version: '' };
    if (matchesOnly(id, patient.name, only)) patients.push(patient);
  }
  return patients;
}

function absentReason(entry: LedgerEntry): AbsentPackage['reason'] {
  if (entry.optional || entry.devOptional) return 'optional';
  if (entry.dev) return 'dev';
  if (entry.peer) return 'peer';
  return 'missing';
}

/** Req 1.2: ledger packages with nothing on disk, sorted by id. */
export function planAbsent(ledger: Ledger, installedIds: readonly string[], only?: readonly string[]): AbsentPackage[] {
  const installed = new Set(installedIds);
  return ledger.entries
    .filter((e) => isModulePath(e.path) && !e.link && !installed.has(e.path) && matchesOnly(e.path, e.name, only))
    .map((e) => ({ id: e.path, name: e.name, version: e.version, reason: absentReason(e) }))
    .sort((a, b) => compareText(a.id, b.id));
}

function lstatOrUndefined(file: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(file);
  } catch {
    return undefined;
  }
}

/**
 * Something Node could load from: a real directory holding more than a nested
 * node_modules/, or a symbolic link (never followed; the package is then
 * examined as not readable, which makes it UNKNOWN rather than absent).
 */
function occupied(dir: string): boolean {
  const stat = lstatOrUndefined(dir);
  if (stat?.isSymbolicLink()) return true;
  if (!stat?.isDirectory()) return false;
  try {
    return readdirSync(dir).some((name) => name !== 'node_modules');
  } catch {
    return false;
  }
}

/**
 * Every installed package id: what disk.ts lists under the root's and each
 * workspace's node_modules (a directory with a package.json), plus ledger
 * packages whose folder lost its package.json or was swapped for a symlink:
 * Node can still load those, so they must not pass as absent.
 */
export function findInstalled(ledger: Ledger): string[] {
  const root = ledger.root;
  const ids = new Set(listInstalledPackages(root));
  for (const entry of ledger.entries) {
    if (isModulePath(entry.path) || entry.link || !isSafeRelative(entry.path)) continue;
    // A workspace source folder: its own node_modules holds installed packages too.
    for (const id of listInstalledPackages(path.join(root, ...entry.path.split('/')))) ids.add(`${entry.path}/${id}`);
  }
  for (const entry of ledger.entries) {
    if (ids.has(entry.path) || entry.link || !isModulePath(entry.path) || !isSafeRelative(entry.path)) continue;
    if (occupied(path.join(root, ...entry.path.split('/')))) ids.add(entry.path);
  }
  // Symbolic links the ledger does not record as links: Node loads through them, so they are
  // patients (graph-drift condemns them). Recorded links (workspaces, npm link --save) are not.
  const links = new Set(ledger.entries.filter((e) => e.link).map((e) => e.path));
  const linked = [...listLinkedPackages(root)];
  for (const entry of ledger.entries) {
    if (isModulePath(entry.path) || entry.link || !isSafeRelative(entry.path)) continue;
    for (const id of listLinkedPackages(path.join(root, ...entry.path.split('/')))) linked.push(`${entry.path}/${id}`);
  }
  for (const id of linked) if (!links.has(id)) ids.add(id);
  return [...ids].sort(compareText);
}

// ───────────────────────────── reanimation targets ─────────────────────────────

function claim(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function isRemote(resolved: string | undefined): boolean {
  return resolved === undefined || /^https?:\/\//i.test(resolved);
}

/**
 * Req 1.3: which published body a patient is compared against.
 *  - identity swap (disk names another package): the ledger identity, so the impostor is caught;
 *  - same name, different version (stale install): the version the disk claims, without the
 *    ledger's integrity (which pins a different tarball), so drift is not mistaken for tampering;
 *  - stray (no ledger entry): what the disk claims;
 *  - otherwise: the ledger entry as recorded.
 */
export function reanimationTarget(p: Patient): ReanimateTarget {
  const name = claim(p.installed?.manifest?.name);
  const version = claim(p.installed?.manifest?.version);
  const e = p.ledger;
  if (!e) return { name: name ?? p.name, version: version ?? p.version };
  const recorded: ReanimateTarget = { name: e.name, version: e.version };
  if (e.integrity !== undefined) recorded.integrity = e.integrity;
  if (e.resolved !== undefined) recorded.resolved = e.resolved;
  if (name !== undefined && name !== e.name) return recorded;
  if (version !== undefined && e.version !== '' && version !== e.version) {
    const drifted: ReanimateTarget = { name: e.name, version };
    // A git/file source stays one: there is still no published body to fetch.
    if (!isRemote(e.resolved) && e.resolved !== undefined) drifted.resolved = e.resolved;
    return drifted;
  }
  return recorded;
}

function targetKey(t: ReanimateTarget): string {
  return JSON.stringify([t.name, t.version, t.integrity ?? '', t.resolved ?? '']);
}

// ───────────────────────────── dependency resolution ─────────────────────────────

/**
 * Req 1.5: Node's lookup of `dep` from the package at `fromId`: its own
 * node_modules, then each enclosing folder's (skipping folders that are
 * themselves named node_modules), up to the project root.
 */
export function resolveId(isInstalled: (id: string) => boolean, fromId: string, dep: string): string | undefined {
  const parts = fromId.split('/');
  for (let i = parts.length; i >= 0; i--) {
    if (i > 0 && parts[i - 1] === 'node_modules') continue;
    const base = parts.slice(0, i).join('/');
    const candidate = base === '' ? `node_modules/${dep}` : `${base}/node_modules/${dep}`;
    if (isInstalled(candidate)) return candidate;
  }
  return undefined;
}

// ───────────────────────────── the body store ─────────────────────────────

type Outcome = { body: Body } | { failure: ReanimationFailure };

function failureOf(error: unknown): ReanimationFailure {
  if (error instanceof ReanimationError) return { reason: error.reason, message: error.message };
  const text = error instanceof Error ? error.message : String(error);
  return { reason: 'FETCH_FAILED', message: `unexpected error while reanimating: ${text}` };
}

/**
 * Reanimated bodies, memoised per target and reference-counted: a body is
 * kept while a patient that may still read it (itself, a bundled descendant,
 * or a patient that asked for it as a transplant donor) is on the table, then
 * dropped. Each body holds its compressed tarball, so this bounds memory.
 */
class BodyStore {
  private readonly outcomes = new Map<string, Promise<Outcome>>();
  private readonly holds = new Map<string, number>();

  constructor(private readonly load: (key: string) => Promise<Outcome>) {}

  hold(key: string): void {
    this.holds.set(key, (this.holds.get(key) ?? 0) + 1);
  }

  release(key: string): void {
    const left = (this.holds.get(key) ?? 1) - 1;
    if (left > 0) {
      this.holds.set(key, left);
      return;
    }
    this.holds.delete(key);
    this.outcomes.delete(key);
  }

  get(key: string): Promise<Outcome> {
    let outcome = this.outcomes.get(key);
    if (!outcome) {
      outcome = this.load(key);
      this.outcomes.set(key, outcome);
    }
    return outcome;
  }
}

// ───────────────────────────── the laboratory ─────────────────────────────

interface Lab {
  root: string;
  registry: RegistryClient | null;
  cacheDir: string;
  patches: LoadedPatches;
  entries: Map<string, LedgerEntry>;
  /** Every installed package (examined or not), by id. */
  known: Map<string, Patient>;
  store: BodyStore;
  targets: Map<string, ReanimateTarget>;
  reads: Map<string, Promise<Patient>>;
}

/** Reads a package's disk state once; strays take the identity their package.json claims. */
function ensureInstalled(lab: Lab, id: string): Promise<Patient> | undefined {
  const patient = lab.known.get(id);
  if (!patient) return undefined;
  let read = lab.reads.get(id);
  if (!read) {
    read = readInstalled(path.join(lab.root, ...id.split('/'))).then((installed) => {
      if (installed) patient.installed = installed;
      if (!patient.ledger) {
        patient.name = claim(installed?.manifest?.name) ?? patient.name;
        patient.version = claim(installed?.manifest?.version) ?? patient.version;
      }
      return patient;
    });
    lab.reads.set(id, read);
  }
  return read;
}

/** The store key of a patient's own body; undefined for bundled packages and strays that claim no version. */
function keyFor(lab: Lab, patient: Patient): string | undefined {
  if (isBundled(patient.ledger)) return undefined;
  if (!patient.ledger && patient.version === '') return undefined;
  const target = reanimationTarget(patient);
  const key = targetKey(target);
  lab.targets.set(key, target);
  return key;
}

/** Ids of the folders a package is nested in, outermost first. */
function ancestorIds(id: string): string[] {
  const out: string[] = [];
  for (let at = id.indexOf('/node_modules/'); at !== -1; at = id.indexOf('/node_modules/', at + 1)) out.push(id.slice(0, at));
  return out;
}

/** The store keys a patient will read for sure: its own body, or (bundled) its ancestors'. */
function plannedKeys(lab: Lab, patient: Patient): string[] {
  const own = keyFor(lab, patient);
  if (own !== undefined) return [own];
  const keys: string[] = [];
  for (const id of ancestorIds(patient.id)) {
    const ancestor = lab.known.get(id);
    const key = ancestor && keyFor(lab, ancestor);
    if (key !== undefined) keys.push(key);
  }
  return keys;
}

/** The ledger entry recording exactly name@version with an integrity (first by id), if any. */
function recordedIdentity(lab: Lab, name: string, version: string): LedgerEntry | undefined {
  let found: LedgerEntry | undefined;
  for (const entry of lab.entries.values()) {
    if (entry.name !== name || entry.version !== version || entry.link || !entry.integrity) continue;
    if (!found || compareText(entry.path, found.path) < 0) found = entry;
  }
  return found;
}

/** One patient's view of the store: every body it touches is held until release(). */
function session(
  lab: Lab,
  planned: readonly string[],
): { bodyOf(id: string): Promise<Body | undefined>; publishedBody(name: string, version: string): Promise<Body | undefined>; release(): void } {
  const held = new Set(planned);
  const fromStore = async (key: string): Promise<Body | undefined> => {
    if (!held.has(key)) {
      held.add(key);
      lab.store.hold(key);
    }
    const outcome = await lab.store.get(key);
    return 'body' in outcome ? outcome.body : undefined;
  };
  const publishedBody = async (name: string, version: string): Promise<Body | undefined> => {
    if (name === '' || version === '') return undefined;
    const entry = recordedIdentity(lab, name, version);
    const target: ReanimateTarget = { name, version };
    if (entry?.integrity !== undefined) target.integrity = entry.integrity;
    if (entry?.resolved !== undefined) target.resolved = entry.resolved;
    const key = targetKey(target);
    lab.targets.set(key, target);
    return fromStore(key);
  };
  const bodyOf = async (id: string): Promise<Body | undefined> => {
    const patient = await ensureInstalled(lab, id);
    if (!patient) return undefined;
    if (isBundled(patient.ledger)) {
      const bundle = locateBundle(id, (p) => lab.entries.get(p));
      const bundler = bundle && (await bodyOf(bundle.bundler));
      return bundle && bundler ? bundledBody(bundler, bundle.subpath, { name: patient.name, version: patient.version }) : undefined;
    }
    const key = keyFor(lab, patient);
    return key === undefined ? undefined : fromStore(key);
  };
  return { bodyOf, publishedBody, release: () => held.forEach((key) => lab.store.release(key)) };
}

async function examine(lab: Lab, patient: Patient, planned: readonly string[], emit: (e: ScanEvent) => void): Promise<PatientResult> {
  emit({ type: 'patient-start', id: patient.id, name: patient.name, version: patient.version });
  const visit = session(lab, planned);
  try {
    const ownKey = keyFor(lab, patient);
    const outcome = ownKey === undefined ? undefined : await lab.store.get(ownKey);
    const ctx: ExamContext = {
      patient,
      registry: lab.registry,
      root: lab.root,
      bodyOf: visit.bodyOf,
      publishedBody: visit.publishedBody,
      resolveDependency: (fromId, dep) => {
        const id = resolveId((candidate) => lab.known.has(candidate), fromId, dep);
        return id === undefined ? undefined : lab.known.get(id);
      },
      patches: lab.patches.forPatient(patient.id),
    };
    if (outcome && 'body' in outcome) ctx.body = outcome.body;
    if (outcome && 'failure' in outcome) ctx.reanimationError = outcome.failure;

    const organs: OrganReport[] = [];
    for (const organ of CREW) {
      const report = await organ.examine(ctx);
      organs.push(report);
      emit({ type: 'organ-done', id: patient.id, report });
    }
    const result: PatientResult = { id: patient.id, name: patient.name, version: patient.version, verdict: patientVerdict(organs), organs };
    if (ctx.body) result.bodySource = ctx.body.source;
    if (ctx.reanimationError) result.reanimationError = ctx.reanimationError;
    emit({ type: 'patient-done', result });
    return result;
  } finally {
    visit.release();
  }
}

/** Runs `task` over `items`, at most `limit` at a time, keeping input order in the output. */
async function pool<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await task(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const VERDICT_RANK: Record<Verdict, number> = { MONSTER: 0, UNKNOWN: 1, ALIVE: 2 };

/** MONSTER first, then UNKNOWN, then ALIVE; ties by id. */
export function sortResults(results: readonly PatientResult[]): PatientResult[] {
  return [...results].sort((a, b) => VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] || compareText(a.id, b.id));
}

function concurrencyOf(value: number | undefined): number {
  if (value === undefined) return DEFAULT_CONCURRENCY;
  if (!Number.isInteger(value) || value < 1) throw new RangeError(`concurrency must be a positive integer, got ${value}`);
  return value;
}

/** Runs the whole autopsy. Throws LedgerError when the lockfile is missing or unusable. */
export async function scan(opts: ScanOptions): Promise<ScanResult> {
  const startedAt = Date.now();
  const concurrency = concurrencyOf(opts.concurrency);
  const ledger = readLedger(opts.dir);
  const offline = opts.offline === true;
  const registry = offline ? null : (opts.registryClient ?? createRegistryClient({ registry: opts.registry ?? defaultRegistry() }));
  const emit = (event: ScanEvent): void => opts.onEvent?.(event);

  const installedIds = findInstalled(ledger);
  const entries = new Map(ledger.entries.map((e) => [e.path, e]));
  const known = new Map(planPatients(ledger, installedIds).map((p) => [p.id, p]));
  const patients = planPatients(ledger, installedIds, opts.only).map((p) => known.get(p.id) as Patient);
  const absent = planAbsent(ledger, installedIds, opts.only);

  const lab: Lab = {
    root: ledger.root,
    registry,
    cacheDir: opts.cache ?? defaultCacheDir(),
    patches: loadPatches(ledger.root),
    entries,
    known,
    targets: new Map(),
    reads: new Map(),
    store: new BodyStore(async (key) => {
      const target = lab.targets.get(key) as ReanimateTarget;
      try {
        return { body: await reanimate(target, { cacheDir: lab.cacheDir, registry: lab.registry }) };
      } catch (error) {
        return { failure: failureOf(error) };
      }
    }),
  };

  emit({ type: 'start', root: ledger.root, lockfile: ledger.lockfilePath, total: patients.length });
  // Every examined body (and every package a bundled one lives in) is read
  // before the crew starts, so evidence that cites another package's disk
  // copy never depends on timing.
  const toRead = new Set(patients.map((p) => p.id));
  for (const p of patients) if (isBundled(p.ledger)) ancestorIds(p.id).forEach((id) => toRead.add(id));
  await pool([...toRead].sort(compareText), concurrency, async (id) => ensureInstalled(lab, id));
  const planned = patients.map((p) => plannedKeys(lab, p));
  for (const keys of planned) keys.forEach((key) => lab.store.hold(key));

  const results = await pool(
    patients.map((p, i) => ({ p, keys: planned[i] ?? [] })),
    concurrency,
    ({ p, keys }) => examine(lab, p, keys, emit),
  );

  const strict = opts.strict === true;
  const sorted = sortResults(results);
  const result: ScanResult = {
    tool: { name: 'dependency-guard', version: VERSION },
    root: ledger.root,
    lockfile: ledger.lockfilePath,
    lockfileVersion: ledger.lockfileVersion,
    offline,
    verdict: overallVerdict(sorted, strict),
    summary: summarize(sorted, Date.now() - startedAt),
    patients: sorted,
    absent,
  };
  emit({ type: 'done', result });
  return result;
}
