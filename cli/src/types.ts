import type { StructuredPatch } from 'diff';

/**
 * Shared contract for Dependency Guard.
 *
 * Vocabulary (see .kiro/steering/product.md):
 *   ledger   – the lockfile (package-lock.json / npm-shrinkwrap.json)
 *   body     – a package's canonical, published contents ("the true body"),
 *              reanimated from its dead sources (npm cache / registry tarball)
 *   installed– what actually lies in node_modules right now
 *   patient  – one installed package under examination
 *   organ    – one autopsy examiner in the crew (byte-diff, script-sniffer, …)
 */

export type Severity = 'critical' | 'warn' | 'info';
export type Vote = 'alive' | 'monster' | 'abstain';
export type Verdict = 'ALIVE' | 'MONSTER' | 'UNKNOWN';
export type OrganId = 'byte-diff' | 'script-sniffer' | 'provenance' | 'graph-drift';

export const ORGANS: readonly OrganId[] = ['byte-diff', 'script-sniffer', 'provenance', 'graph-drift'];

/**
 * Consultants: examiners called in on request, after the crew (`--against`
 * a seal, `--advisories`). They vote exactly like an organ, but are not part
 * of the crew, so a scan without them is unchanged.
 */
export type ConsultId = 'seal' | 'advisories';
export const CONSULTS: readonly ConsultId[] = ['seal', 'advisories'];
/** An organ of the crew or a consultant. */
export type ExaminerId = OrganId | ConsultId;

export interface Finding {
  organ: ExaminerId;
  severity: Severity;
  /** Stable machine-readable code, e.g. FILE_MODIFIED. Catalogue: .kiro/specs/autopsy-crew/design.md */
  code: string;
  /** One human sentence. */
  message: string;
  /** Package-relative POSIX path, when the finding is about one file. */
  file?: string;
  /** Extra evidence: diff excerpt (added lines prefixed "+ "), script text, URLs… */
  detail?: string;
}

export interface OrganReport {
  organ: ExaminerId;
  vote: Vote;
  /** One short line shown next to the organ in the report. */
  summary: string;
  findings: Finding[];
}

// ───────────────────────────── ledger ─────────────────────────────

export interface LedgerEntry {
  /** Lockfile key, e.g. "node_modules/a/node_modules/@s/b". Always POSIX. */
  path: string;
  /** Real package name (alias-aware: entry.name ?? derived from path). */
  name: string;
  version: string;
  integrity?: string;
  resolved?: string;
  dev?: boolean;
  optional?: boolean;
  devOptional?: boolean;
  peer?: boolean;
  inBundle?: boolean;
  link?: boolean;
  hasInstallScript?: boolean;
}

export interface Ledger {
  /** Absolute path of the lockfile that was read. */
  lockfilePath: string;
  lockfileVersion: number;
  /** Absolute project root (directory containing the lockfile). */
  root: string;
  /** Every package entry except the root "" entry. */
  entries: LedgerEntry[];
}

// ───────────────────────────── bodies ─────────────────────────────

export interface FileFingerprint {
  /** Lowercase hex sha512 of the file bytes. */
  sha512: string;
  size: number;
}

export interface PackageManifest {
  name?: string;
  version?: string;
  scripts?: Record<string, string>;
  bin?: string | Record<string, string>;
  gypfile?: boolean;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  [key: string]: unknown;
}

/** The canonical published body, reanimated and integrity-verified. */
export interface Body {
  name: string;
  version: string;
  /** SRI string the tarball bytes were verified against. */
  integrity: string;
  /** Where the verified tarball bytes came from. */
  source: 'cache' | 'registry';
  /** Package-relative POSIX path → fingerprint. Regular files only (links/dirs skipped). */
  files: Map<string, FileFingerprint>;
  /** Parsed package.json from the tarball ({} if absent/unparseable). */
  manifest: PackageManifest;
  /** Canonical bytes of one file, or undefined if not in the tarball. */
  read(file: string): Buffer | undefined;
  /** Non-fatal observations made while reanimating (e.g. "npm cache entry failed integrity, re-downloaded"). */
  notes: string[];
}

/** What is actually on disk for one package directory. */
export interface InstalledBody {
  /** Absolute directory. */
  dir: string;
  /** Package-relative POSIX path → fingerprint, regular files only, nested node_modules/ excluded. */
  files: Map<string, FileFingerprint>;
  /** Package-relative POSIX paths that are symbolic links (never followed). */
  symlinks: string[];
  /** Package-relative POSIX paths that are neither regular files, directories nor symbolic links (FIFOs, sockets, devices). Never opened. */
  special: string[];
  /** Parsed on-disk package.json, undefined if missing or unparseable. */
  manifest?: PackageManifest;
  /** Current bytes of a file (follows nothing: returns undefined for symlinks/missing). */
  read(file: string): Buffer | undefined;
}

// ───────────────────────────── patients ─────────────────────────────

export interface Patient {
  /** Install path relative to project root, POSIX, e.g. "node_modules/is-odd". Unique. */
  id: string;
  /** Identity under examination (ledger name, or on-disk claim for strays). */
  name: string;
  /** Ledger version, or on-disk claim for strays. */
  version: string;
  /** Ledger record; undefined ⇒ stray (on disk, not in lockfile). */
  ledger?: LedgerEntry;
  /** On-disk state; undefined ⇒ not installed. */
  installed?: InstalledBody;
  /**
   * Set by the orchestrator from the node_modules census when this entry is
   * not a package folder npm made (a loose file, an unlisted folder, a link
   * the ledger does not vouch for, a hijacked .bin entry). Such a patient has
   * no ledger record, no version and no installed body: it is never
   * reanimated, and graph-drift condemns it from this record alone.
   */
  anomaly?: PatientAnomaly;
  /**
   * The ledger marks this package `inBundle` without an integrity, but no
   * package above it bundles it. `ledger` then holds a copy of the entry
   * without the flag, so the crew examines an ordinary registry package.
   */
  forgedBundle?: boolean;
  /**
   * The ledger marks this entry `link: true` yet records a registry tarball
   * (an http(s) `resolved`) or an integrity for it, which npm never writes,
   * and a real folder sits there. `ledger` then holds a copy of the entry
   * without the flag, so the crew examines an ordinary registry package.
   */
  forgedLink?: boolean;
}

export type AnomalyKind =
  /** A regular file, FIFO, socket or device directly in a node_modules or scope folder. */
  | 'loose-file'
  /** A folder without package.json, not in the ledger, holding more than a nested node_modules. */
  | 'unlisted-directory'
  /** A symbolic link where a package folder would be, which the ledger does not record. */
  | 'unrecorded-link'
  /** A scope folder, a package's own node_modules folder or a .bin folder that is a symbolic link. */
  | 'folder-link'
  /** A link the ledger records, now pointing somewhere else than recorded. */
  | 'retargeted-link'
  /** A node_modules/.bin entry that is not a link to a bin an installed package declares. */
  | 'bin-hijack';

/** Census evidence about one anomalous node_modules entry. Read, never followed. */
export interface PatientAnomaly {
  kind: AnomalyKind;
  /** For links: the link text exactly as stored (never followed). */
  target?: string;
  /** What should be there instead (the recorded link target, the file a package declares as this bin…). */
  expected?: string;
  /** The ledger identity (name@version) recorded at this path, if any. */
  recorded?: string;
  /** Further evidence: what a folder holds, why a link is not one npm made. */
  detail?: string;
}

// ───────────────────────────── registry ─────────────────────────────

export interface RegistrySignature {
  keyid: string;
  sig: string;
}

/** Subset of GET {registry}/{name}/{version}. */
export interface VersionManifest {
  name: string;
  version: string;
  dist: {
    integrity?: string;
    shasum?: string;
    tarball?: string;
    signatures?: RegistrySignature[];
    attestations?: { url: string; provenance?: { predicateType: string } };
  };
  scripts?: Record<string, string>;
  [key: string]: unknown;
}

export interface RegistryKey {
  keyid: string;
  key: string; // base64 DER SPKI
  keytype: string;
  scheme: string;
  expires: string | null;
}

/** Network access. JSON methods memoise; tarball() shares in-flight downloads only. JSON methods return undefined on HTTP 404. */
export interface RegistryClient {
  readonly registryUrl: string;
  /** GET {registry}/{name}/{version}; undefined on 404. Throws on network failure. */
  versionManifest(name: string, version: string): Promise<VersionManifest | undefined>;
  /** GET {registry}/-/npm/v1/keys */
  keys(): Promise<RegistryKey[]>;
  /**
   * When name@version was published: the packument's `time[version]` (ISO 8601);
   * undefined when the registry records none (or 404). Throws on network failure.
   * Optional: without it a signature by a key with an `expires` cannot be dated.
   */
  publishTime?(name: string, version: string): Promise<string | undefined>;
  /** GET an attestations URL (JSON); undefined on 404. */
  attestations(url: string): Promise<unknown | undefined>;
  /** GET a tarball; throws on failure. */
  tarball(url: string): Promise<Buffer>;
}

// ───────────────────────────── examination ─────────────────────────────

export interface ExamContext {
  patient: Patient;
  /**
   * The reanimated canonical body for this patient, or undefined when it could
   * not be reanimated (reason in `reanimationError`).
   */
  body?: Body;
  reanimationError?: ReanimationFailure;
  /**
   * Set when the version the installed package.json claims (it differs from the
   * ledger's) could not be reanimated: `body` is then the ledger-pinned body
   * instead, and this says why the claimed version failed.
   */
  claimFailure?: ReanimationFailure;
  /** null when running --offline. */
  registry: RegistryClient | null;
  /** Absolute project root. */
  root: string;
  /** Reanimate (memoised) another patient by id — used to verify organ transplants. */
  bodyOf(patientId: string): Promise<Body | undefined>;
  /** Node-style resolution of `depName` as seen from patient `fromId`; undefined if not installed. */
  resolveDependency(fromId: string, depName: string): Patient | undefined;
  /** patch-package patches that target this patient (may be empty). */
  patches: PackagePatch[];
  /**
   * The verified published body of `name@version`, whether or not it is
   * installed (memoised). Uses the ledger's integrity for that exact
   * name@version when the ledger records one (npm records optional platform
   * packages even when it skipped installing them), else the registry's.
   * Undefined when it cannot be reanimated. For explaining files an install
   * script copied from a package the patient's published manifest declares.
   */
  publishedBody(name: string, version: string): Promise<Body | undefined>;
  /** The patient at an install path, if the scan knows one (to judge a bundled package by its bundler). */
  patientAt?(id: string): Patient | undefined;
}

export interface Examiner {
  organ: ExaminerId;
  /** Human title shown in the report, e.g. "Byte-diff". */
  title: string;
  examine(ctx: ExamContext): Promise<OrganReport>;
}

export type ReanimationReason =
  | 'NO_INTEGRITY' // ledger has no integrity and we are offline / registry has none
  | 'NOT_REGISTRY_SOURCE' // git/file/link dependency: no published body exists
  | 'OFFLINE_CACHE_MISS' // --offline and the npm cache does not hold the tarball
  | 'INTEGRITY_MISMATCH' // downloaded tarball does not match the ledger integrity
  | 'NOT_FOUND' // registry has no such version (404)
  | 'FETCH_FAILED' // network error
  | 'CORRUPT_TARBALL'; // bytes verified but could not be parsed as .tgz

export interface ReanimationFailure {
  reason: ReanimationReason;
  message: string;
}

/** One file of a patch-package patch, targeting one installed package. */
export interface PackagePatch {
  /** Absolute path of the .patch file. */
  patchFile: string;
  /** Package-relative POSIX file path inside the patched package. */
  file: string;
  /** Parsed single-file patch, as accepted by diff.applyPatch(). */
  patch: StructuredPatch;
  /** The patch creates this file (old side is /dev/null). */
  creates: boolean;
  /** The patch deletes this file (new side is /dev/null). */
  deletes: boolean;
}

// ───────────────────────────── results ─────────────────────────────

export interface PatientResult {
  id: string;
  name: string;
  version: string;
  verdict: Verdict;
  organs: OrganReport[];
  /** Where the canonical body came from, if reanimated. */
  bodySource?: 'cache' | 'registry';
  reanimationError?: ReanimationFailure;
}

/** A ledger entry with nothing on disk. Informational; never changes the verdict. */
export interface AbsentPackage {
  id: string;
  name: string;
  version: string;
  /** optional/dev/peer ⇒ legitimately skipped by npm; missing ⇒ expected but not installed. */
  reason: 'optional' | 'dev' | 'peer' | 'missing';
}

export interface ScanSummary {
  examined: number;
  alive: number;
  monster: number;
  unknown: number;
  durationMs: number;
}

export interface ScanResult {
  tool: { name: 'dependency-guard'; version: string };
  root: string;
  lockfile: string;
  lockfileVersion: number;
  offline: boolean;
  /** Overall verdict: MONSTER if any patient is MONSTER; else UNKNOWN if strict and any UNKNOWN; else ALIVE. */
  verdict: Verdict;
  summary: ScanSummary;
  /** Sorted: MONSTER first, then UNKNOWN, then ALIVE; ties by id. */
  patients: PatientResult[];
  absent: AbsentPackage[];
  /** Set by `--against`: the seal every patient was also compared with. */
  seal?: SealReference;
  /** Set by `--advisories`: the malware advisory database every patient was looked up in. */
  advisories?: AdvisoryReference;
}

export interface SealReference {
  /** Absolute path of the seal file. */
  file: string;
  /** sha512 SRI of the seal's canonical content (what `--seal-digest` pins). */
  digest: string;
  /** When it was sealed (ISO 8601). */
  sealedAt: string;
  /** Packages the seal holds. */
  packages: number;
  /** The lockfile changed since the seal was made. */
  lockfileChanged: boolean;
}

export interface AdvisoryReference {
  source: 'osv';
  /** Distinct name@version pairs looked up. */
  checked: number;
  /** Known-malicious releases found among them. */
  malicious: number;
  /** Installed packages not looked up: not from the public npm registry (or a mirror DEPGUARD_ADVISORY_REGISTRIES names). */
  notLookedUp?: number;
}

export interface ScanOptions {
  /** Project directory containing package-lock.json / npm-shrinkwrap.json. */
  dir: string;
  offline?: boolean;
  /** Restrict to these package names (all install paths of each name). */
  only?: string[];
  strict?: boolean;
  concurrency?: number;
  /** Default: process.env.npm_config_registry || https://registry.npmjs.org */
  registry?: string;
  /** npm cache root (the dir that contains _cacache). Default: npm_config_cache || ~/.npm (Windows: %LocalAppData%/npm-cache). */
  cache?: string;
  /** Inject a registry client (tests). Ignored when offline. */
  registryClient?: RegistryClient;
  /** Progress events for live rendering. */
  onEvent?: (event: ScanEvent) => void;
  /** Consultants that examine every patient after the crew (seal, advisories). Their votes count like an organ's. */
  consultants?: readonly Examiner[];
}

export type ScanEvent =
  | { type: 'start'; root: string; lockfile: string; total: number }
  | { type: 'patient-start'; id: string; name: string; version: string }
  | { type: 'organ-done'; id: string; report: OrganReport }
  | { type: 'patient-done'; result: PatientResult }
  | { type: 'done'; result: ScanResult };

/** Exit codes used by the CLI and the GitHub Action. */
export const EXIT = { ALIVE: 0, MONSTER: 1, ERROR: 2, UNKNOWN_STRICT: 3 } as const;
