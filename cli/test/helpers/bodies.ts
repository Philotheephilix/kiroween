import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { structuredPatch } from 'diff';
import type {
  Body,
  ExamContext,
  FileFingerprint,
  InstalledBody,
  LedgerEntry,
  PackageManifest,
  PackagePatch,
  Patient,
  ReanimationFailure,
  RegistryClient,
  RegistryKey,
  RegistrySignature,
  VersionManifest,
} from '../../src/types.js';

/**
 * In-memory builders for the autopsy crew's tests: no disk, no network.
 * A Tree maps package-relative POSIX paths to file contents.
 */
export type Tree = Record<string, string | Buffer>;

export const ROOT = '/project';

export function toBuffer(content: string | Buffer): Buffer {
  return typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
}

export function sha512Hex(data: Buffer): string {
  return createHash('sha512').update(data).digest('hex');
}

export function fingerprint(data: Buffer): FileFingerprint {
  return { sha512: sha512Hex(data), size: data.length };
}

export function sriOf(data: Buffer | string, algorithm: 'sha512' | 'sha1' = 'sha512'): string {
  return `${algorithm}-${createHash(algorithm).update(toBuffer(data)).digest('base64')}`;
}

function parseJson(content: string | Buffer | undefined): PackageManifest | undefined {
  if (content === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(toBuffer(content).toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as PackageManifest) : undefined;
  } catch {
    return undefined;
  }
}

function isNested(file: string): boolean {
  return file.startsWith('node_modules/') || file.includes('/node_modules/');
}

/** A package.json text. */
export function manifestText(manifest: PackageManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export interface BodyOptions {
  name?: string;
  version?: string;
  integrity?: string;
  source?: 'cache' | 'registry';
  notes?: string[];
}

/** A true body. The integrity is a deterministic stand-in unless given. */
export function makeBody(tree: Tree, opts: BodyOptions = {}): Body {
  const manifest = parseJson(tree['package.json']) ?? {};
  const name = opts.name ?? (typeof manifest.name === 'string' ? manifest.name : 'pkg');
  const version = opts.version ?? (typeof manifest.version === 'string' ? manifest.version : '1.0.0');
  const files = new Map<string, FileFingerprint>();
  for (const [file, content] of Object.entries(tree)) files.set(file, fingerprint(toBuffer(content)));
  return {
    name,
    version,
    integrity: opts.integrity ?? sriOf(`tarball of ${name}@${version}`),
    source: opts.source ?? 'cache',
    files,
    manifest,
    read: (file) => (Object.hasOwn(tree, file) ? toBuffer(tree[file] as string | Buffer) : undefined),
    notes: opts.notes ?? [],
  };
}

export interface InstalledOptions {
  dir?: string;
  /** Package-relative paths that are symlinks (never readable). */
  symlinks?: string[];
  /** Package-relative paths that are FIFOs, sockets or devices (never readable). */
  special?: string[];
}

/** What lies on disk. Paths under node_modules/ are readable but excluded from `files`, as disk.ts does. */
export function makeInstalled(tree: Tree, opts: InstalledOptions = {}): InstalledBody {
  const symlinks = [...(opts.symlinks ?? [])];
  const linked = (file: string): boolean => symlinks.some((l) => file === l || file.startsWith(`${l}/`));
  const files = new Map<string, FileFingerprint>();
  for (const [file, content] of Object.entries(tree)) {
    if (!isNested(file) && !linked(file)) files.set(file, fingerprint(toBuffer(content)));
  }
  return {
    dir: opts.dir ?? `${ROOT}/node_modules/pkg`,
    files,
    symlinks,
    special: [...(opts.special ?? [])],
    manifest: linked('package.json') ? undefined : parseJson(tree['package.json']),
    read: (file) => (Object.hasOwn(tree, file) && !linked(file) ? toBuffer(tree[file] as string | Buffer) : undefined),
  };
}

export function makeLedgerEntry(entry: Partial<LedgerEntry> & { name: string; version: string }): LedgerEntry {
  return {
    path: `node_modules/${entry.name}`,
    integrity: sriOf(`tarball of ${entry.name}@${entry.version}`),
    resolved: `https://registry.npmjs.org/${entry.name}/-/${entry.name.split('/').pop() ?? entry.name}-${entry.version}.tgz`,
    ...entry,
  };
}

export interface ContextOptions {
  patient: Patient;
  body?: Body;
  reanimationError?: ReanimationFailure;
  registry?: RegistryClient | null;
  /** Other patients, by id, for resolveDependency. */
  patients?: Patient[];
  /** True bodies of other patients, by id, for bodyOf. */
  bodies?: Record<string, Body>;
  patches?: PackagePatch[];
  /** bodyOf throws for these ids. */
  bodyOfThrows?: string[];
  /** Published bodies by "name@version", for publishedBody (installed or not). */
  published?: Record<string, Body>;
}

/** Node-style lookup of `dep` from `fromId` over a set of patient ids. */
export function resolveFrom(ids: Iterable<string>, fromId: string, dep: string): string | undefined {
  const known = new Set(ids);
  let base = fromId;
  for (;;) {
    const candidate = `${base}/node_modules/${dep}`;
    if (known.has(candidate)) return candidate;
    const cut = base.lastIndexOf('/node_modules/');
    if (cut === -1) break;
    base = base.slice(0, cut);
  }
  return known.has(`node_modules/${dep}`) ? `node_modules/${dep}` : undefined;
}

export function makeContext(opts: ContextOptions): ExamContext {
  const patients = new Map<string, Patient>([[opts.patient.id, opts.patient], ...(opts.patients ?? []).map((p): [string, Patient] => [p.id, p])]);
  const ctx: ExamContext = {
    patient: opts.patient,
    registry: opts.registry ?? null,
    root: ROOT,
    bodyOf: async (id) => {
      if (opts.bodyOfThrows?.includes(id)) throw new Error(`cannot reanimate ${id}`);
      return opts.bodies?.[id];
    },
    resolveDependency: (fromId, dep) => {
      const id = resolveFrom(patients.keys(), fromId, dep);
      return id === undefined ? undefined : patients.get(id);
    },
    patches: opts.patches ?? [],
    publishedBody: async (name, version) => opts.published?.[`${name}@${version}`],
  };
  if (opts.body) ctx.body = opts.body;
  if (opts.reanimationError) ctx.reanimationError = opts.reanimationError;
  return ctx;
}

export interface ScenarioOptions {
  name?: string;
  version?: string;
  id?: string;
  /** The published tarball contents. */
  published: Tree;
  /** What is on disk (defaults to the published tree). */
  installed?: Tree;
  symlinks?: string[];
  /** Package-relative paths that are FIFOs, sockets or devices on disk. */
  special?: string[];
  /** Ledger overrides; null makes the patient a stray. */
  ledger?: Partial<LedgerEntry> | null;
  patches?: PackagePatch[];
  registry?: RegistryClient | null;
  bodyOptions?: BodyOptions;
  patients?: Patient[];
  bodies?: Record<string, Body>;
  /** Published bodies by "name@version", for publishedBody (installed or not). */
  publishedBodies?: Record<string, Body>;
}

/** One patient whose true body and installed body come from trees. */
export function scenario(opts: ScenarioOptions): { ctx: ExamContext; body: Body; patient: Patient } {
  const name = opts.name ?? 'pkg';
  const version = opts.version ?? '1.0.0';
  const id = opts.id ?? `node_modules/${name}`;
  const body = makeBody(opts.published, { name, version, ...opts.bodyOptions });
  const installed = makeInstalled(opts.installed ?? opts.published, { dir: `${ROOT}/${id}`, symlinks: opts.symlinks ?? [], special: opts.special ?? [] });
  const patient: Patient = { id, name, version, installed };
  if (opts.ledger !== null) patient.ledger = makeLedgerEntry({ name, version, path: id, integrity: body.integrity, ...opts.ledger });
  const ctx = makeContext({
    patient,
    body,
    registry: opts.registry ?? null,
    patches: opts.patches ?? [],
    patients: opts.patients ?? [],
    bodies: opts.bodies ?? {},
    published: opts.publishedBodies ?? {},
  });
  return { ctx, body, patient };
}

/** A patch-package style patch for one file. */
export function makePatch(file: string, before: string, after: string, opts: { patchFile?: string; creates?: boolean; deletes?: boolean } = {}): PackagePatch {
  const creates = opts.creates ?? false;
  const deletes = opts.deletes ?? false;
  const patch = structuredPatch(creates ? '/dev/null' : `a/${file}`, deletes ? '/dev/null' : `b/${file}`, before, after, undefined, undefined, { context: 3 });
  return { patchFile: opts.patchFile ?? `${ROOT}/patches/pkg+1.0.0.patch`, file, patch, creates, deletes };
}

/** package.json + index.js, the shape of a tiny published package. */
export function smallPackage(manifest: PackageManifest = {}, extra: Tree = {}): Tree {
  return {
    'package.json': manifestText({ name: 'pkg', version: '1.0.0', main: 'index.js', ...manifest }),
    'index.js': "'use strict';\nmodule.exports = function isOdd(n) {\n  return n % 2 === 1;\n};\n",
    ...extra,
  };
}

// ───────────────────────────── registry fakes ─────────────────────────────

export interface FakeRegistryOptions {
  registryUrl?: string;
  /** Keyed by "name@version"; missing ⇒ 404. */
  manifests?: Record<string, VersionManifest>;
  keys?: RegistryKey[];
  /** Keyed by URL; missing ⇒ 404. */
  attestations?: Record<string, unknown>;
  failManifests?: boolean;
  failKeys?: boolean;
  failAttestations?: boolean;
  /** Keyed by "name@version": the packument time. When the option is absent, the client has no publishTime method. */
  publishTimes?: Record<string, string>;
  failPublishTime?: boolean;
}

export type FakeRegistry = RegistryClient & { calls: string[] };

export function fakeRegistry(opts: FakeRegistryOptions = {}): FakeRegistry {
  const calls: string[] = [];
  return {
    registryUrl: opts.registryUrl ?? 'https://registry.npmjs.org',
    calls,
    async versionManifest(name, version) {
      calls.push(`manifest ${name}@${version}`);
      if (opts.failManifests) throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org');
      return opts.manifests?.[`${name}@${version}`];
    },
    async keys() {
      calls.push('keys');
      if (opts.failKeys) throw new Error('socket hang up');
      return opts.keys ?? [];
    },
    async attestations(url) {
      calls.push(`attestations ${url}`);
      if (opts.failAttestations) throw new Error('ECONNRESET');
      return opts.attestations?.[url];
    },
    async tarball(url) {
      calls.push(`tarball ${url}`);
      throw new Error('fake registry serves no tarballs');
    },
    ...(opts.publishTimes || opts.failPublishTime
      ? {
          async publishTime(name: string, version: string) {
            calls.push(`time ${name}@${version}`);
            if (opts.failPublishTime) throw new Error('ETIMEDOUT');
            return opts.publishTimes?.[`${name}@${version}`];
          },
        }
      : {}),
  };
}

export interface SigningKey {
  keyid: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
  /** As GET /-/npm/v1/keys serves it. */
  registryKey: RegistryKey;
}

/** A fresh ECDSA P-256 key, shaped like an npm registry key. */
export function makeSigningKey(keyid = 'SHA256:depguard-test-key', expires: string | null = null): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return {
    keyid,
    privateKey,
    publicKey,
    registryKey: { keyid, key: der.toString('base64'), keytype: 'ecdsa-sha2-nistp256', scheme: 'ecdsa-sha2-nistp256', expires },
  };
}

export function signRegistry(key: SigningKey, name: string, version: string, integrity: string): RegistrySignature {
  const sig = sign('sha256', Buffer.from(`${name}@${version}:${integrity}`), key.privateKey);
  return { keyid: key.keyid, sig: sig.toString('base64') };
}

/** A version manifest whose dist.integrity is signed by `key` (unsigned when key is null). */
export function signedManifest(
  name: string,
  version: string,
  integrity: string,
  key: SigningKey | null,
  dist: Partial<VersionManifest['dist']> = {},
): VersionManifest {
  return {
    name,
    version,
    dist: {
      integrity,
      tarball: `https://registry.npmjs.org/${name}/-/${name.split('/').pop() ?? name}-${version}.tgz`,
      ...(key ? { signatures: [signRegistry(key, name, version, integrity)] } : {}),
      ...dist,
    },
  };
}

// ───────────────────────────── X.509 + DSSE ─────────────────────────────

function derLength(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number);
  const out = [40 * first + second];
  for (const part of rest) {
    const chunk = [part & 0x7f];
    for (let v = part >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

const seq = (...content: Buffer[]): Buffer => tlv(0x30, ...content);

/** A minimal self-signed X.509 v3 certificate (DER) for `key`, with a URI subjectAltName like Fulcio's. */
export function selfSignedCertificate(key: SigningKey, sanUri = 'https://github.com/depguard/fixture/.github/workflows/release.yml@refs/heads/main'): Buffer {
  const algorithm = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const name = seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from('depguard test')))));
  const validity = seq(tlv(0x17, Buffer.from('250101000000Z')), tlv(0x17, Buffer.from('350101000000Z')));
  const spki = key.publicKey.export({ type: 'spki', format: 'der' });
  const san = seq(oid('2.5.29.17'), tlv(0x04, seq(tlv(0x86, Buffer.from(sanUri)))));
  const tbs = seq(tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, Buffer.from([0x01, 0x23])), algorithm, name, validity, name, spki, tlv(0xa3, seq(san)));
  return seq(tbs, algorithm, tlv(0x03, Buffer.from([0]), sign('sha256', tbs, key.privateKey)));
}

export function dssePaeOf(payloadType: string, payload: Buffer): Buffer {
  const type = Buffer.from(payloadType);
  return Buffer.concat([Buffer.from(`DSSEv1 ${type.length} `), type, Buffer.from(` ${payload.length} `), payload]);
}

export interface StatementOptions {
  name: string;
  version: string;
  sha512: string;
  repository?: string;
  commit?: string;
  workflow?: string;
  ref?: string;
}

/** An in-toto v1 statement with an SLSA v1 predicate, as npm publishes from GitHub Actions. */
export function slsaV1Statement(o: StatementOptions): object {
  return {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [{ name: `pkg:npm/${o.name.replace('@', '%40')}@${o.version}`, digest: { sha512: o.sha512 } }],
    predicateType: 'https://slsa.dev/provenance/v1',
    predicate: {
      buildDefinition: {
        buildType: 'https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1',
        externalParameters: {
          workflow: { ref: o.ref ?? 'refs/heads/main', repository: o.repository ?? 'https://github.com/depguard/fixture', path: o.workflow ?? '.github/workflows/release.yml' },
        },
        resolvedDependencies: [{ uri: 'git+https://github.com/depguard/fixture@refs/heads/main', digest: { gitCommit: o.commit ?? '0123456789abcdef0123456789abcdef01234567' } }],
      },
      runDetails: { builder: { id: 'https://github.com/actions/runner/github-hosted' } },
    },
  };
}

export interface BundleOptions {
  /** Sign this payload instead of the statement (to forge a mismatch). */
  signedPayload?: Buffer;
  /** Certificate DER; null omits it. Defaults to a self-signed cert for the signing key. */
  certificate?: Buffer | null;
  /** v0.2 bundles carry the chain in x509CertificateChain. */
  chain?: boolean;
  predicateType?: string;
}

/** One npm attestation entry: { predicateType, bundle } with a DSSE envelope signed by `key`. */
export function provenanceAttestation(statement: object, key: SigningKey, opts: BundleOptions = {}): object {
  const payloadType = 'application/vnd.in-toto+json';
  const payload = Buffer.from(JSON.stringify(statement));
  const sig = sign('sha256', dssePaeOf(payloadType, opts.signedPayload ?? payload), key.privateKey);
  const cert = opts.certificate === undefined ? selfSignedCertificate(key) : opts.certificate;
  const certificate = cert === null ? {} : opts.chain ? { x509CertificateChain: { certificates: [{ rawBytes: cert.toString('base64') }] } } : { certificate: { rawBytes: cert.toString('base64') } };
  return {
    predicateType: opts.predicateType ?? 'https://slsa.dev/provenance/v1',
    bundle: {
      mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
      verificationMaterial: { ...certificate, tlogEntries: [] },
      dsseEnvelope: { payload: payload.toString('base64'), payloadType, signatures: [{ sig: sig.toString('base64'), keyid: '' }] },
    },
  };
}

// ───────────────────────────── live registry ─────────────────────────────

export const OFFLINE_TESTS = process.env['DEPGUARD_OFFLINE_TESTS'] === '1';

/** A minimal fetch-based RegistryClient for integration tests (memoised, 404 ⇒ undefined). */
export function liveRegistry(registryUrl = 'https://registry.npmjs.org'): RegistryClient {
  const memo = new Map<string, Promise<unknown>>();
  const getJson = (url: string): Promise<unknown> => {
    let pending = memo.get(url);
    if (!pending) {
      pending = fetch(url, { headers: { accept: 'application/json', 'user-agent': 'dependency-guard-tests' } }).then(async (res) => {
        if (res.status === 404) return undefined;
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        return res.json();
      });
      memo.set(url, pending);
    }
    return pending;
  };
  return {
    registryUrl,
    versionManifest: async (name, version) => (await getJson(`${registryUrl}/${name.replace('/', '%2f')}/${version}`)) as VersionManifest | undefined,
    keys: async () => ((await getJson(`${registryUrl}/-/npm/v1/keys`)) as { keys?: RegistryKey[] } | undefined)?.keys ?? [],
    attestations: (url) => getJson(url),
    // The full packument's `time` map, as the real client reads it, so a retired key can be dated.
    publishTime: async (name, version) => {
      const doc = (await getJson(`${registryUrl}/${name.replace('/', '%2f')}`)) as { time?: Record<string, unknown> } | undefined;
      const time = doc?.time?.[version];
      return typeof time === 'string' ? time : undefined;
    },
    tarball: async (url) => {
      const res = await fetch(url, { headers: { 'user-agent': 'dependency-guard-tests' } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
