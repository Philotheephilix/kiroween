import path from 'node:path';
import { defaultCacheDir } from './cache.js';
import { planCensus, workspaceFolders } from './census.js';
import { CREW } from './crew/index.js';
import { readInstalled, surveyNodeModules } from './disk.js';
import { assertNpmInstall, insideRoot, nameFromPath, readLedger } from './lockfile.js';
import { loadPatches } from './patches.js';
import type { LoadedPatches } from './patches.js';
import { bundledBody, locateBundle, reanimate, ReanimationError } from './reanimate.js';
import type { ReanimateTarget } from './reanimate.js';
import { createRegistryClient, defaultRegistry } from './registry.js';
import type {
  AbsentPackage,
  Body,
  ExamContext,
  Examiner,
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
 * An `inBundle` flag no package above backs up (none bundles it, or the
 * bundler's verified tarball lacks it) is a forgery: the patient is examined
 * as an ordinary registry package and graph-drift reports BUNDLE_FORGED.
 *
 * Which entries are patients is decided by the node_modules census
 * (disk.ts surveyNodeModules → census.ts planCensus): every entry of every
 * node_modules tree Node can resolve from is a package, or an anomaly that
 * graph-drift condemns.
 */

export const DEFAULT_CONCURRENCY = 8;

// ───────────────────────────── planning ─────────────────────────────

/** A ledger key for an installed package (not a workspace source folder). */
function isModulePath(key: string): boolean {
  return key.startsWith('node_modules/') || key.includes('/node_modules/');
}

/** Compares strings by code unit: deterministic across locales. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function matchesOnly(id: string, name: string, only: readonly string[] | undefined): boolean {
  return !only || only.length === 0 || only.includes(name) || only.includes(nameFromPath(id));
}

/** --only also selects an anomaly that impersonates a selected name ("is-number.js", ".bin/esbuild", "debug/node_modules"). */
function selected(p: Patient, only: readonly string[] | undefined): boolean {
  if (matchesOnly(p.id, p.name, only)) return true;
  if (!p.anomaly || !only) return false;
  const bare = p.name.replace(/\.(?:c?js|mjs|json|node)$/, '');
  const last = bare.split('/').pop() ?? bare;
  const owner = bare.replace(/\/node_modules$/, '');
  return [bare, last, owner].some((n) => only.includes(n));
}

/** A bundled dependency with no integrity of its own: never reanimated standalone. */
export function isBundled(entry: LedgerEntry | undefined): boolean {
  return entry?.inBundle === true && !entry.integrity;
}

function absentReason(entry: LedgerEntry): AbsentPackage['reason'] {
  if (entry.optional || entry.devOptional) return 'optional';
  if (entry.dev) return 'dev';
  if (entry.peer) return 'peer';
  return 'missing';
}

/** Req 1.2: ledger packages with nothing on disk, sorted by id. `presentIds`: ledger paths found on disk in any form. */
export function planAbsent(ledger: Ledger, presentIds: Iterable<string>, only?: readonly string[]): AbsentPackage[] {
  const installed = new Set(presentIds);
  return ledger.entries
    .filter((e) => isModulePath(e.path) && !e.link && !installed.has(e.path) && matchesOnly(e.path, e.name, only))
    .map((e) => ({ id: e.path, name: e.name, version: e.version, reason: absentReason(e) }))
    .sort((a, b) => compareText(a.id, b.id));
}

// ───────────────────────────── reanimation targets ─────────────────────────────

function claim(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function isRemote(resolved: string | undefined): boolean {
  return resolved === undefined || /^https?:\/\//i.test(resolved);
}

/** Finds the ledger entry recording exactly name@version with an integrity, if any. */
export type RecordedLookup = (name: string, version: string) => LedgerEntry | undefined;

/**
 * Req 1.3: which published body a patient is compared against.
 *  - identity swap (disk names another package): the ledger identity, so the impostor is caught;
 *  - same name, different version (stale install): the version the disk claims, without the
 *    ledger's integrity (which pins a different tarball), so drift is not mistaken for tampering;
 *  - stray (no ledger entry): what the disk claims;
 *  - otherwise: the ledger entry as recorded.
 * A claimed name@version (drift or stray) that the ledger records elsewhere with an
 * integrity is reanimated against that pinned integrity (`recorded`), so it verifies
 * offline from the npm cache too. When the registry answers that the claimed version
 * does not exist (NOT_FOUND), the patient is compared with the ledger-pinned body
 * instead (fallbackTarget); offline or on a network failure it stays UNKNOWN.
 */
export function reanimationTarget(p: Patient, recorded?: RecordedLookup): ReanimateTarget {
  const name = claim(p.installed?.manifest?.name);
  const version = claim(p.installed?.manifest?.version);
  const e = p.ledger;
  const claimed = (claimedName: string, claimedVersion: string, keepResolved?: string): ReanimateTarget => {
    const target: ReanimateTarget = { name: claimedName, version: claimedVersion };
    const pinned = keepResolved === undefined && claimedVersion !== '' ? recorded?.(claimedName, claimedVersion) : undefined;
    if (pinned?.integrity !== undefined) {
      target.integrity = pinned.integrity;
      if (pinned.resolved !== undefined) target.resolved = pinned.resolved;
    }
    // A git/file source stays one: there is still no published body to fetch.
    if (keepResolved !== undefined) target.resolved = keepResolved;
    return target;
  };
  if (!e) return claimed(name ?? p.name, version ?? p.version);
  const ledgerTarget = recordedTarget(e);
  if (name !== undefined && name !== e.name) return ledgerTarget;
  if (version !== undefined && e.version !== '' && version !== e.version) {
    return claimed(e.name, version, !isRemote(e.resolved) && e.resolved !== undefined ? e.resolved : undefined);
  }
  return ledgerTarget;
}

function recordedTarget(e: LedgerEntry): ReanimateTarget {
  const target: ReanimateTarget = { name: e.name, version: e.version };
  if (e.integrity !== undefined) target.integrity = e.integrity;
  if (e.resolved !== undefined) target.resolved = e.resolved;
  return target;
}

/**
 * A2-02: the ledger-pinned body a drifted patient falls back to when the version its
 * package.json claims does not exist according to the registry (NOT_FOUND).
 * A version that cannot be shown to exist explains nothing, so the disk is held to
 * the body the ledger pins: a tamper hidden behind a version bump surfaces as
 * FILE_MODIFIED. Only for registry entries that pin an integrity; undefined otherwise.
 */
export function fallbackTarget(p: Patient, recorded?: RecordedLookup): ReanimateTarget | undefined {
  const e = p.ledger;
  if (!e?.integrity || !isRemote(e.resolved) || p.anomaly) return undefined;
  const primary = reanimationTarget(p, recorded);
  const pinned = recordedTarget(e);
  return targetKey(primary) === targetKey(pinned) ? undefined : pinned;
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

/** A patient's own body, or why there is none; `claimFailure`: the body is the ledger-pinned stand-in (A2-02). */
interface OwnBody {
  body?: Body;
  failure?: ReanimationFailure;
  claimFailure?: ReanimationFailure;
}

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
  /** Link id → id of the patient Node reaches through it (npm's linked-strategy store links). */
  links: Map<string, string>;
  /** Valid links to workspaces and file: folders (not patients, but Node stops at them). */
  folderLinks: Set<string>;
  store: BodyStore;
  targets: Map<string, ReanimateTarget>;
  reads: Map<string, Promise<Patient>>;
  /** name@version → the ledger entry pinning it with an integrity (built on first use). */
  identities?: Map<string, LedgerEntry>;
  /** Examiners called in after the crew (ScanOptions.consultants). */
  consultants?: readonly Examiner[];
}

/** Reads a package's disk state once; strays take the identity their package.json claims. */
function ensureInstalled(lab: Lab, id: string): Promise<Patient> | undefined {
  const patient = lab.known.get(id);
  if (!patient) return undefined;
  if (patient.anomaly) return Promise.resolve(patient);
  let read = lab.reads.get(id);
  if (!read) {
    const folder = path.join(lab.root, ...id.split('/'));
    // Ids come from the census walk, so this always holds; a path that escaped the root is never read (DG-SEC-10).
    const contained = !/[\\:\0]/.test(id) && insideRoot(lab.root, folder) && folder !== path.resolve(lab.root);
    read = (contained ? readInstalled(folder) : Promise.resolve(undefined)).then((installed) => {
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

/** The store key of a patient's own body; undefined for bundled packages, anomalies and strays that claim no version. */
function keyFor(lab: Lab, patient: Patient): string | undefined {
  if (patient.anomaly || isBundled(patient.ledger)) return undefined;
  if (!patient.ledger && patient.version === '') return undefined;
  return remember(lab, reanimationTarget(patient, (name, version) => recordedIdentity(lab, name, version)));
}

/** The store key of the ledger-pinned body a drifted patient falls back to (fallbackTarget), if any. */
function fallbackKeyFor(lab: Lab, patient: Patient): string | undefined {
  if (isBundled(patient.ledger)) return undefined;
  const target = fallbackTarget(patient, (name, version) => recordedIdentity(lab, name, version));
  return target === undefined ? undefined : remember(lab, target);
}

function remember(lab: Lab, target: ReanimateTarget): string {
  const key = targetKey(target);
  lab.targets.set(key, target);
  return key;
}

/** The ledger entry of the patient at `id` (lookups by install path, so store-linked packages resolve too). */
function entryAtId(lab: Lab, id: string): LedgerEntry | undefined {
  return lab.known.get(id)?.ledger;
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
  if (!lab.identities) {
    const index = new Map<string, LedgerEntry>();
    for (const entry of lab.entries.values()) {
      if (entry.link || !entry.integrity) continue;
      const key = JSON.stringify([entry.name, entry.version]);
      const found = index.get(key);
      if (!found || compareText(entry.path, found.path) < 0) index.set(key, entry);
    }
    lab.identities = index;
  }
  return lab.identities.get(JSON.stringify([name, version]));
}

/** One patient's view of the store: every body it touches is held until release(). */
function session(
  lab: Lab,
  planned: readonly string[],
): {
  bodyOf(id: string): Promise<Body | undefined>;
  publishedBody(name: string, version: string): Promise<Body | undefined>;
  ownBody(patient: Patient): Promise<OwnBody>;
  release(): void;
} {
  const held = new Set(planned);
  const outcomeOf = (key: string): Promise<Outcome> => {
    if (!held.has(key)) {
      held.add(key);
      lab.store.hold(key);
    }
    return lab.store.get(key);
  };
  const fromStore = async (key: string): Promise<Body | undefined> => {
    const outcome = await outcomeOf(key);
    return 'body' in outcome ? outcome.body : undefined;
  };
  /** A patient's own body: the claimed one, else (A2-02) the ledger-pinned one, with why the claim failed. */
  const ownBody = async (patient: Patient): Promise<OwnBody> => {
    const key = keyFor(lab, patient);
    if (key === undefined) return {};
    const outcome = await outcomeOf(key);
    if ('body' in outcome) return { body: outcome.body };
    // Only the registry's own "no such version" proves the claim is a lie. An offline cache
    // miss or a network failure proves nothing (an honest stale install looks the same), so
    // those stay UNKNOWN rather than guessing (steering: offline says UNKNOWN, never guesses).
    if (outcome.failure.reason !== 'NOT_FOUND') return { failure: outcome.failure };
    const fallback = fallbackKeyFor(lab, patient);
    const pinned = fallback === undefined ? undefined : await outcomeOf(fallback);
    if (pinned && 'body' in pinned) return { body: pinned.body, claimFailure: outcome.failure };
    return { failure: outcome.failure };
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
      const bundle = locateBundle(id, (p) => entryAtId(lab, p));
      const bundler = bundle && (await bodyOf(bundle.bundler));
      return bundle && bundler ? bundledBody(bundler, bundle.subpath, { name: patient.name, version: patient.version }) : undefined;
    }
    return (await ownBody(patient)).body;
  };
  return { bodyOf, publishedBody, ownBody, release: () => held.forEach((key) => lab.store.release(key)) };
}

async function examine(lab: Lab, patient: Patient, planned: readonly string[], emit: (e: ScanEvent) => void): Promise<PatientResult> {
  emit({ type: 'patient-start', id: patient.id, name: patient.name, version: patient.version });
  const visit = session(lab, planned);
  try {
    const own = await visit.ownBody(patient);
    const ctx: ExamContext = {
      patient,
      registry: lab.registry,
      root: lab.root,
      bodyOf: visit.bodyOf,
      publishedBody: visit.publishedBody,
      resolveDependency: (fromId, dep) => {
        // A linked workspace is where Node stops too: it is not a patient, so the answer is "none", never a farther copy.
        const id = resolveId((candidate) => lab.known.has(candidate) || lab.links.has(candidate) || lab.folderLinks.has(candidate), fromId, dep);
        return id === undefined ? undefined : lab.known.get(lab.links.get(id) ?? id);
      },
      patches: lab.patches.forPatient(patient.id),
      patientAt: (id) => lab.known.get(id),
    };
    if (own.body) ctx.body = own.body;
    if (own.failure) ctx.reanimationError = own.failure;
    if (own.claimFailure) ctx.claimFailure = own.claimFailure;

    const organs: OrganReport[] = [];
    for (const organ of [...CREW, ...(lab.consultants ?? [])]) {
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

/**
 * A bundled patient whose bundler's verified tarball does not carry it was
 * never bundled: the `inBundle` flag is forged. It is examined as an ordinary
 * registry package instead (decided before the crew starts, so every organ
 * and every bodyOf() sees the same identity).
 */
async function unmaskForgedBundles(lab: Lab, patients: readonly Patient[], concurrency: number): Promise<string[]> {
  const bundled = patients
    .map((p) => ({ p, bundle: isBundled(p.ledger) ? locateBundle(p.id, (id) => entryAtId(lab, id)) : undefined }))
    .filter((x): x is { p: Patient; bundle: { bundler: string; subpath: string } } => x.bundle !== undefined);
  const keys = new Map<string, string>();
  for (const { bundle } of bundled) {
    const bundler = lab.known.get(bundle.bundler);
    const key = bundler && keyFor(lab, bundler);
    if (key !== undefined) keys.set(bundle.bundler, key);
  }
  const held = [...new Set(keys.values())].sort(compareText);
  held.forEach((key) => lab.store.hold(key));
  const bodies = new Map<string, Body | undefined>();
  await pool(held, concurrency, async (key) => {
    const outcome = await lab.store.get(key);
    bodies.set(key, 'body' in outcome ? outcome.body : undefined);
  });
  for (const { p, bundle } of bundled) {
    const key = keys.get(bundle.bundler);
    const body = key === undefined ? undefined : bodies.get(key);
    if (!body || body.files.has(`${bundle.subpath}/package.json`) || !p.ledger) continue;
    const { inBundle: _forged, ...plain } = p.ledger;
    p.ledger = plain;
    p.forgedBundle = true;
  }
  return held;
}

/** Runs the whole autopsy. Throws LedgerError when the lockfile is missing or unusable, or node_modules is not npm's. */
export async function scan(opts: ScanOptions): Promise<ScanResult> {
  const startedAt = Date.now();
  const concurrency = concurrencyOf(opts.concurrency);
  assertNpmInstall(opts.dir);
  const ledger = readLedger(opts.dir);
  const offline = opts.offline === true;
  const registry = offline ? null : (opts.registryClient ?? createRegistryClient({ registry: opts.registry ?? defaultRegistry() }));
  const emit = (event: ScanEvent): void => opts.onEvent?.(event);

  const plan = planCensus(ledger, surveyNodeModules(ledger.root, workspaceFolders(ledger)));
  const entries = new Map(ledger.entries.map((e) => [e.path, e]));
  const known = new Map(plan.patients.map((p) => [p.id, p]));
  const patients = plan.patients.filter((p) => selected(p, opts.only));
  const absent = planAbsent(ledger, plan.present, opts.only);

  const lab: Lab = {
    root: ledger.root,
    registry,
    cacheDir: opts.cache ?? defaultCacheDir(),
    patches: loadPatches(ledger.root),
    entries,
    known,
    links: plan.links,
    folderLinks: plan.folderLinks,
    targets: new Map(),
    reads: new Map(),
    ...(opts.consultants && opts.consultants.length > 0 ? { consultants: opts.consultants } : {}),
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
  const bundlers = await unmaskForgedBundles(lab, patients, concurrency);
  const planned = patients.map((p) => plannedKeys(lab, p));
  for (const keys of planned) keys.forEach((key) => lab.store.hold(key));
  bundlers.forEach((key) => lab.store.release(key));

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
