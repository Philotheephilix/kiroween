import { X509Certificate, createPublicKey, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { ExamContext, Examiner, Finding, LedgerEntry, RegistryClient, RegistryKey, VersionManifest } from '../types.js';
import { bySeverity, defineExaminer, finding, plural, printable, shortHash, summaryOf } from './shared.js';
import type { Examination } from './shared.js';

/**
 * Provenance: does the registry vouch for this integrity (ECDSA signature),
 * and does any SLSA provenance bind to this exact tarball? Requirement 3.
 *
 * Checked: the registry's ECDSA P-256 signature over `name@version:integrity`
 * against /-/npm/v1/keys; the in-toto subject sha512 against the tarball; the
 * DSSE signature against the bundle's leaf certificate key.
 * NOT checked: the Fulcio certificate chain and Rekor transparency-log
 * inclusion (`npm audit signatures` does that).
 */

const ORGAN = 'provenance' as const;
const SLSA_PREFIX = 'https://slsa.dev/provenance/';
/** Hosts that serve the same public npm registry. */
const NPM_REGISTRY_HOSTS = new Set(['registry.npmjs.org', 'registry.yarnpkg.com']);
const NOT_CHECKED = 'not checked: the Fulcio certificate chain and Rekor transparency-log inclusion; run `npm audit signatures` for those';

// ───────────────────────────── integrity strings ─────────────────────────────

export type Algorithm = 'sha512' | 'sha384' | 'sha256' | 'sha1';
const ALGORITHMS: readonly [Algorithm, number][] = [
  ['sha512', 64],
  ['sha384', 48],
  ['sha256', 32],
  ['sha1', 20],
];

/** Hex digests per algorithm of an SRI string; malformed or unknown tokens are ignored. */
export function integrityDigests(sri: string | undefined): Map<Algorithm, Set<string>> {
  const out = new Map<Algorithm, Set<string>>();
  for (const token of (sri ?? '').trim().split(/\s+/)) {
    const m = /^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/]+={0,2})(?:\?.*)?$/.exec(token);
    const alg = m?.[1] as Algorithm | undefined;
    const b64 = m?.[2];
    if (!alg || !b64) continue;
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length !== ALGORITHMS.find(([a]) => a === alg)?.[1]) continue;
    const set = out.get(alg) ?? new Set<string>();
    set.add(bytes.toString('hex'));
    out.set(alg, set);
  }
  return out;
}

/**
 * Compare a ledger SRI string `a` with the registry's `b` on their strongest
 * common algorithm. Every digest the ledger lists for that algorithm must be
 * one the registry published: npm accepts a tarball matching ANY of the
 * ledger's digests, so a single decoy digest beside the real one is a forgery.
 */
export function compareIntegrity(a: string | undefined, b: string | undefined): 'match' | 'mismatch' | 'incomparable' {
  const da = integrityDigests(a);
  const db = integrityDigests(b);
  for (const [alg] of ALGORITHMS) {
    const x = da.get(alg);
    const y = db.get(alg);
    if (x && y) return [...x].every((d) => y.has(d)) ? 'match' : 'mismatch';
  }
  return 'incomparable';
}

function sha512HexOf(sri: string | undefined): string | undefined {
  const set = integrityDigests(sri).get('sha512');
  return set ? [...set][0] : undefined;
}

/** The registry's integrity claim: dist.integrity plus dist.shasum as sha1. */
function registryIntegrity(dist: VersionManifest['dist']): string {
  const parts: string[] = [];
  if (typeof dist.integrity === 'string') parts.push(dist.integrity);
  if (typeof dist.shasum === 'string' && /^[0-9a-f]{40}$/i.test(dist.shasum)) parts.push(`sha1-${Buffer.from(dist.shasum, 'hex').toString('base64')}`);
  return parts.join(' ');
}

// ───────────────────────────── signatures ─────────────────────────────

/** The digest to use with a public key: none for EdDSA, else by curve (SHA-256 for P-256). */
function digestFor(key: KeyObject): string | null {
  if (key.asymmetricKeyType === 'ed25519' || key.asymmetricKeyType === 'ed448') return null;
  const curve = key.asymmetricKeyDetails?.namedCurve;
  if (curve === 'secp384r1') return 'sha384';
  if (curve === 'secp521r1') return 'sha512';
  return 'sha256';
}

/** A registry key (base64 DER SPKI) as a KeyObject. Throws if unusable. */
export function registryPublicKey(keyB64: string): KeyObject {
  return createPublicKey({ key: Buffer.from(keyB64, 'base64'), format: 'der', type: 'spki' });
}

/** Verify a base64 signature over `data`; a malformed signature is simply invalid. */
export function verifySignature(data: Buffer, sigB64: string, key: KeyObject): boolean {
  try {
    return verify(digestFor(key), data, key, Buffer.from(sigB64, 'base64'));
  } catch {
    return false;
  }
}

/** The message npm's registry signs: `${name}@${version}:${integrity}`. */
export function registrySignedMessage(name: string, version: string, integrity: string): Buffer {
  return Buffer.from(`${name}@${version}:${integrity}`, 'utf8');
}

/** DSSE pre-authentication encoding: "DSSEv1 <len(type)> <type> <len(body)> <body>", lengths in bytes. */
export function dssePae(payloadType: string, payload: Buffer): Buffer {
  const type = Buffer.from(payloadType, 'utf8');
  return Buffer.concat([Buffer.from(`DSSEv1 ${type.length} `), type, Buffer.from(` ${payload.length} `), payload]);
}

export interface DsseEnvelope {
  payload: string;
  payloadType: string;
  signatures: { sig: string; keyid?: string }[];
}

/** True when any of the envelope's signatures verifies over the PAE with `key`. */
export function verifyDsse(envelope: DsseEnvelope, key: KeyObject): boolean {
  const pae = dssePae(envelope.payloadType, Buffer.from(envelope.payload, 'base64'));
  return envelope.signatures.some((s) => typeof s.sig === 'string' && verifySignature(pae, s.sig, key));
}

// ───────────────────────────── attestation bundles ─────────────────────────────

function at(value: unknown, ...path: (string | number)[]): unknown {
  let cur = value;
  for (const key of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[key];
  }
  return cur;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The leaf certificate of a Sigstore bundle (v0.3 `certificate`, or v0.1/v0.2 `x509CertificateChain`). */
export function certificateOf(bundle: unknown): X509Certificate | undefined {
  const raw = str(at(bundle, 'verificationMaterial', 'certificate', 'rawBytes')) ?? str(at(bundle, 'verificationMaterial', 'x509CertificateChain', 'certificates', 0, 'rawBytes'));
  if (!raw) return undefined;
  try {
    return new X509Certificate(Buffer.from(raw, 'base64'));
  } catch {
    return undefined;
  }
}

/** The DSSE envelope of a bundle, if well-formed. */
export function envelopeOf(bundle: unknown): DsseEnvelope | undefined {
  const env = at(bundle, 'dsseEnvelope');
  const payload = str(at(env, 'payload'));
  const payloadType = str(at(env, 'payloadType'));
  const sigs = at(env, 'signatures');
  if (!payload || !payloadType || !Array.isArray(sigs)) return undefined;
  const signatures = sigs.filter((s): s is { sig: string; keyid?: string } => typeof at(s, 'sig') === 'string' && at(s, 'sig') !== '');
  return { payload, payloadType, signatures };
}

export interface SlsaSource {
  repository?: string;
  commit?: string;
  workflow?: string;
  ref?: string;
  builder?: string;
}

/** Source repository and commit from an SLSA v1 or v0.2 in-toto statement. */
export function slsaSource(statement: unknown): SlsaSource {
  const predicate = at(statement, 'predicate');
  const workflow = at(predicate, 'buildDefinition', 'externalParameters', 'workflow');
  const out: SlsaSource = {};
  const set = (key: keyof SlsaSource, value: string | undefined): void => {
    if (value !== undefined) out[key] = value;
  };
  if (workflow !== undefined) {
    set('repository', str(at(workflow, 'repository')));
    set('workflow', str(at(workflow, 'path')));
    set('ref', str(at(workflow, 'ref')));
    set('commit', str(at(predicate, 'buildDefinition', 'resolvedDependencies', 0, 'digest', 'gitCommit')));
    set('builder', str(at(predicate, 'runDetails', 'builder', 'id')));
    return out;
  }
  const configSource = at(predicate, 'invocation', 'configSource');
  const uri = str(at(configSource, 'uri'));
  if (uri) {
    // "git+https://github.com/o/r@refs/heads/main": the ref follows the last "@" in the path.
    const bare = uri.replace(/^git\+/, '');
    const pathStart = bare.indexOf('/', bare.indexOf('://') + 3);
    const atSign = bare.lastIndexOf('@');
    const hasRef = pathStart !== -1 && atSign > pathStart;
    set('repository', hasRef ? bare.slice(0, atSign) : bare);
    if (hasRef) set('ref', bare.slice(atSign + 1));
  }
  set('commit', str(at(configSource, 'digest', 'sha1')));
  set('workflow', str(at(configSource, 'entryPoint')));
  set('builder', str(at(predicate, 'builder', 'id')));
  return out;
}

/** Lowercase sha512 hex digests of an in-toto statement's subjects. */
export function subjectDigests(statement: unknown): string[] {
  const subjects = at(statement, 'subject');
  if (!Array.isArray(subjects)) return [];
  return subjects.map((s) => str(at(s, 'digest', 'sha512'))?.toLowerCase()).filter((d): d is string => d !== undefined);
}

// ───────────────────────────── the organ ─────────────────────────────

export const provenance: Examiner = defineExaminer(ORGAN, 'Provenance', examineProvenance);

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return undefined;
  }
}

function sameRegistryHost(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return true;
  return a === b || (NPM_REGISTRY_HOSTS.has(a) && NPM_REGISTRY_HOSTS.has(b));
}

function isRegistryPackage(ctx: ExamContext): boolean {
  const ledger = ctx.patient.ledger;
  if (ctx.reanimationError?.reason === 'NOT_REGISTRY_SOURCE' || ledger?.link) return false;
  return ledger?.resolved === undefined || /^https?:\/\//i.test(ledger.resolved);
}

async function examineProvenance(ctx: ExamContext): Promise<Examination> {
  const registry = ctx.registry;
  if (!registry) return { examined: false, summary: 'offline: the registry was not consulted', findings: [] };
  if (!isRegistryPackage(ctx)) return { examined: false, summary: 'not a registry package: nothing to vouch for', findings: [] };
  const ledger = ctx.patient.ledger;
  if (ledger?.inBundle && !ledger.integrity) return { examined: false, summary: "bundled: vouched for by its parent's tarball", findings: [] };
  if (!ledger && ctx.patient.version === '') return { examined: false, summary: 'claims no version: nothing to vouch for', findings: [] };

  const name = ctx.body?.name ?? ctx.patient.name;
  const version = ctx.body?.version ?? ctx.patient.version;
  let manifest: VersionManifest | undefined;
  try {
    manifest = await registry.versionManifest(name, version);
  } catch (err) {
    return {
      examined: false,
      summary: 'registry unreachable: nothing verified',
      findings: [finding(ORGAN, 'REGISTRY_UNREACHABLE', `could not reach ${registry.registryUrl} for ${name}@${version}`, { detail: printable(err instanceof Error ? err.message : String(err)) })],
    };
  }
  const resolvedHost = hostOf(ledger?.resolved);
  const registryHost = hostOf(registry.registryUrl);
  if (!manifest) {
    if (!sameRegistryHost(resolvedHost, registryHost)) {
      return { examined: false, summary: `resolved from ${resolvedHost ?? 'elsewhere'}, not this registry`, findings: [] };
    }
    return {
      examined: true,
      summary: `the registry has no record of ${name}@${version}`,
      findings: [
        finding(ORGAN, 'VERSION_UNPUBLISHED', `the registry has no record of ${name}@${version} (HTTP 404)`, {
          detail: `npm removes malware versions this way; check https://www.npmjs.com/package/${name}?activeTab=versions`,
        }),
      ],
    };
  }

  const findings: Finding[] = [];
  const forged = ledgerForgery(ledger, name, version, manifest, resolvedHost, registryHost);
  if (forged) findings.push(forged);
  findings.push(...(await checkSignatures(registry, manifest, name, version)));
  const sameAsLedger = ledger !== undefined && ledger.name === name && ledger.version === version;
  const tarballSha512 = sha512HexOf(ctx.body?.integrity) ?? (sameAsLedger ? sha512HexOf(ledger.integrity) : undefined) ?? sha512HexOf(manifest.dist.integrity);
  findings.push(...(await checkAttestations(registry, manifest, tarballSha512)));
  return { examined: true, summary: summarize(findings), findings };
}

/** Requirement 3.2. Compared only when the examined identity is the ledger's own. */
function ledgerForgery(
  ledger: LedgerEntry | undefined,
  name: string,
  version: string,
  manifest: VersionManifest,
  resolvedHost: string | undefined,
  registryHost: string | undefined,
): Finding | undefined {
  if (!ledger?.integrity || ledger.name !== name || ledger.version !== version) return undefined;
  const claimed = registryIntegrity(manifest.dist);
  if (compareIntegrity(ledger.integrity, claimed) !== 'mismatch') return undefined;
  const from = resolvedHost && !sameRegistryHost(resolvedHost, registryHost) ? ` (resolved from ${resolvedHost})` : '';
  return finding(ORGAN, 'LEDGER_FORGED', `lockfile integrity for ${name}@${version}${from} contradicts the registry`, {
    detail: [`ledger:   ${printable(ledger.integrity)}`, `registry: ${printable(claimed)}`, ...(ledger.resolved ? [`resolved: ${printable(ledger.resolved)}`] : [])].join('\n'),
  });
}

/** Requirement 3.3. Every signature must verify, as `npm audit signatures` requires. */
async function checkSignatures(registry: RegistryClient, manifest: VersionManifest, name: string, version: string): Promise<Finding[]> {
  const raw: unknown = manifest.dist.signatures;
  const signatures = Array.isArray(raw) ? raw.filter((s): s is { keyid: string; sig: string } => typeof at(s, 'keyid') === 'string' && typeof at(s, 'sig') === 'string') : [];
  const signedName = typeof manifest.name === 'string' ? manifest.name : name;
  const signedVersion = typeof manifest.version === 'string' ? manifest.version : version;
  const subject = `${signedName}@${signedVersion}`;
  if (signatures.length === 0) return [finding(ORGAN, 'UNSIGNED', `the registry serves no signature for ${subject}`)];
  const integrity = manifest.dist.integrity;
  if (typeof integrity !== 'string' || integrity === '') {
    return [finding(ORGAN, 'SIGNATURE_INVALID', `registry signatures for ${subject} cannot hold: dist.integrity is missing`)];
  }
  let keys: RegistryKey[];
  try {
    keys = await registry.keys();
  } catch (err) {
    return [finding(ORGAN, 'REGISTRY_UNREACHABLE', 'could not fetch the registry signing keys', { detail: printable(err instanceof Error ? err.message : String(err)) })];
  }
  const message = registrySignedMessage(signedName, signedVersion, integrity);
  const verified: RegistryKey[] = [];
  const invalid: string[] = [];
  const unknown: string[] = [];
  for (const sig of signatures) {
    const key = keys.find((k) => k.keyid === sig.keyid);
    let publicKey: KeyObject | undefined;
    try {
      publicKey = key ? registryPublicKey(key.key) : undefined;
    } catch {
      publicKey = undefined;
    }
    if (!key || !publicKey) unknown.push(sig.keyid);
    else if (verifySignature(message, sig.sig, publicKey)) verified.push(key);
    else invalid.push(sig.keyid);
  }
  const findings: Finding[] = [];
  const signed = `signed message: ${printable(message.toString('utf8'))}`;
  if (invalid.length > 0) {
    findings.push(finding(ORGAN, 'SIGNATURE_INVALID', `registry signature for ${subject} does not verify`, { detail: [signed, ...invalid.map((k) => `key: ${printable(k)}`)].join('\n') }));
  }
  if (unknown.length > 0) {
    findings.push(finding(ORGAN, 'SIGNATURE_UNKNOWN_KEY', `${subject} is signed with ${plural(unknown.length, 'key')} the registry does not publish (or that cannot be used)`, { detail: unknown.map((k) => `key: ${printable(k)}`).join('\n') }));
  }
  // DG-SEC-12, as `npm audit signatures`: a key with an `expires` vouches only for versions
  // published before it expired. Without a publish time such a signature cannot be dated.
  const dated = await datedKeys(registry, signedName, signedVersion, verified);
  verified.splice(0, verified.length, ...dated.valid);
  if (dated.expired.length > 0) {
    findings.push(
      finding(ORGAN, 'SIGNATURE_KEY_EXPIRED', `${subject} is signed with registry key ${printable(dated.expired[0]?.keyid ?? '')}, which expired ${printable((dated.expired[0]?.expires ?? '').slice(0, 10))}, before it was published`, {
        detail: [signed, `published: ${printable(dated.published ?? '')}`, ...uniqueKeys(dated.expired).map((k) => `key: ${printable(k.keyid)} (expires ${printable(k.expires ?? '')})`)].join('\n'),
      }),
    );
  }
  if (dated.undated.length > 0 && verified.length === 0) {
    findings.push(
      finding(ORGAN, 'SIGNATURE_KEY_EXPIRED', `${subject} is signed only with registry key ${printable(dated.undated[0]?.keyid ?? '')}, which expires ${printable((dated.undated[0]?.expires ?? '').slice(0, 10))}, and its publish time is unknown`, {
        detail: [signed, `the registry did not say when ${subject} was published, so the signature cannot be dated against the key's expiry${dated.timeError ? ` (${printable(dated.timeError)})` : ''}`, ...uniqueKeys(dated.undated).map((k) => `key: ${printable(k.keyid)} (expires ${printable(k.expires ?? '')})`)].join('\n'),
      }),
    );
  }
  if (verified.length > 0) {
    const retired = verified.filter((k) => k.expires);
    const retiredText = retired.length > 0 ? ` (signed with retired registry key ${printable(retired[0]?.keyid ?? '')}, expires ${printable((retired[0]?.expires ?? '').slice(0, 10))})` : '';
    findings.push(
      finding(ORGAN, 'SIGNATURE_VERIFIED', `registry signature verified for ${subject}${retiredText}`, {
        detail: [signed, ...uniqueKeys(verified).map((k) => `key: ${printable(k.keyid)} (${printable(k.keytype)}${k.expires ? `, expires ${printable(k.expires)}` : ''})`)].join('\n'),
      }),
    );
  }
  return findings;
}

interface DatedKeys {
  /** Keys that vouch for this version: no expiry, or published before it. */
  valid: RegistryKey[];
  /** Keys that had expired when this version was published. */
  expired: RegistryKey[];
  /** Keys with an expiry, where the publish time is unknown. */
  undated: RegistryKey[];
  published?: string;
  timeError?: string;
}

/** Splits cryptographically verified keys by their expiry against the version's publish time. */
async function datedKeys(registry: RegistryClient, name: string, version: string, verified: RegistryKey[]): Promise<DatedKeys> {
  const out: DatedKeys = { valid: [], expired: [], undated: [] };
  const expiring = verified.filter((k) => k.expires);
  let publishedAt = Number.NaN;
  if (expiring.length > 0 && registry.publishTime) {
    try {
      const time = await registry.publishTime(name, version);
      if (typeof time === 'string') {
        out.published = time.slice(0, 64);
        publishedAt = Date.parse(out.published);
      }
    } catch (err) {
      out.timeError = (err instanceof Error ? err.message : String(err)).slice(0, 200);
    }
  }
  for (const key of verified) {
    const expiresAt = key.expires ? Date.parse(key.expires) : Number.NaN;
    if (!key.expires) out.valid.push(key);
    else if (Number.isNaN(publishedAt) || Number.isNaN(expiresAt)) out.undated.push(key);
    else if (publishedAt < expiresAt) out.valid.push(key);
    else out.expired.push(key);
  }
  return out;
}

function uniqueKeys(keys: RegistryKey[]): RegistryKey[] {
  return keys.filter((k, i) => keys.findIndex((o) => o.keyid === k.keyid) === i);
}

/** Requirement 3.4. */
async function checkAttestations(registry: RegistryClient, manifest: VersionManifest, tarballSha512: string | undefined): Promise<Finding[]> {
  const advertised = manifest.dist.attestations;
  const url = str(advertised?.url);
  if (!advertised || !url) return [];
  let doc: unknown;
  try {
    doc = await registry.attestations(url);
  } catch (err) {
    return [finding(ORGAN, 'ATTESTATION_UNAVAILABLE', 'the advertised attestations could not be fetched', { detail: `${printable(url)}\n${printable(err instanceof Error ? err.message : String(err))}` })];
  }
  if (doc === undefined) return [finding(ORGAN, 'ATTESTATION_UNAVAILABLE', 'the advertised attestations are missing (HTTP 404)', { detail: printable(url) })];
  const list = at(doc, 'attestations');
  if (!Array.isArray(list)) return [finding(ORGAN, 'ATTESTATION_UNAVAILABLE', 'the attestation document is unreadable', { detail: printable(url) })];
  const slsa = list.filter((a) => str(at(a, 'predicateType'))?.startsWith(SLSA_PREFIX));
  if (slsa.length === 0) {
    return advertised.provenance ? [finding(ORGAN, 'ATTESTATION_UNAVAILABLE', 'SLSA provenance is advertised but absent from the attestations', { detail: printable(url) })] : [];
  }
  return slsa.flatMap((a) => checkProvenance(a, tarballSha512));
}

function checkProvenance(attestation: unknown, tarballSha512: string | undefined): Finding[] {
  const bundle = at(attestation, 'bundle');
  const envelope = envelopeOf(bundle);
  if (!envelope) return [finding(ORGAN, 'ATTESTATION_UNAVAILABLE', 'the SLSA provenance bundle has no usable DSSE envelope')];
  const payload = Buffer.from(envelope.payload, 'base64');
  let statement: unknown;
  try {
    statement = JSON.parse(payload.toString('utf8'));
  } catch {
    statement = undefined;
  }
  const findings: Finding[] = [];
  let bound = false;
  if (statement === undefined) {
    findings.push(finding(ORGAN, 'ATTESTATION_UNAVAILABLE', 'the SLSA provenance statement is not valid JSON'));
  } else if (tarballSha512 === undefined) {
    findings.push(finding(ORGAN, 'ATTESTATION_UNAVAILABLE', 'no sha512 is known for the tarball, so provenance cannot be bound to it'));
  } else {
    const digests = subjectDigests(statement);
    bound = digests.includes(tarballSha512);
    if (!bound) {
      findings.push(
        finding(ORGAN, 'PROVENANCE_MISMATCH', 'SLSA provenance attests a different tarball', {
          detail: [`attested sha512: ${digests.length > 0 ? digests.map(shortHash).join(', ') : '(none)'}`, `tarball sha512:  ${shortHash(tarballSha512)}`].join('\n'),
        }),
      );
    }
  }
  const certificate = certificateOf(bundle);
  if (!certificate) {
    findings.push(finding(ORGAN, 'ATTESTATION_UNAVAILABLE', 'the SLSA provenance bundle has no readable leaf certificate'));
    return findings;
  }
  if (envelope.signatures.length === 0) {
    findings.push(finding(ORGAN, 'ATTESTATION_UNAVAILABLE', 'the SLSA provenance envelope carries no signature'));
    return findings;
  }
  if (!verifyDsse(envelope, certificate.publicKey)) {
    findings.push(
      finding(ORGAN, 'PROVENANCE_SIGNATURE_INVALID', 'the SLSA provenance signature does not verify for its leaf certificate', {
        detail: `certificate: ${printable(certificate.subjectAltName ?? certificate.subject)}`,
      }),
    );
    return findings;
  }
  if (bound) findings.push(provenanceVerified(statement, certificate));
  return findings;
}

function provenanceVerified(statement: unknown, certificate: X509Certificate): Finding {
  const src = slsaSource(statement);
  const commit = src.commit ? ` at ${src.commit.slice(0, 12)}` : '';
  const message = src.repository ? `SLSA provenance: built from ${printable(src.repository)}${printable(commit)}` : 'SLSA provenance verified (source repository not stated)';
  const lines = [
    src.repository && `repository: ${src.repository}`,
    src.commit && `commit: ${src.commit}`,
    src.workflow && `workflow: ${src.workflow}${src.ref ? ` (${src.ref})` : ''}`,
    src.builder && `builder: ${src.builder}`,
    certificate.subjectAltName && `certificate: ${certificate.subjectAltName}`,
  ].filter((l): l is string => typeof l === 'string');
  return finding(ORGAN, 'PROVENANCE_VERIFIED', message, { detail: [...lines.map(printable), NOT_CHECKED].join('\n') });
}

/** Summaries for the condemning codes, whose messages are too long to cut well. */
const CRITICAL_SUMMARY: Record<string, string> = {
  LEDGER_FORGED: 'forged ledger: integrity differs from the registry',
  SIGNATURE_INVALID: 'registry signature does not verify',
  PROVENANCE_MISMATCH: 'SLSA provenance attests a different tarball',
  PROVENANCE_SIGNATURE_INVALID: 'SLSA provenance signature does not verify',
};

function summarize(findings: Finding[]): string {
  const critical = bySeverity(findings, 'critical');
  const warn = bySeverity(findings, 'warn');
  const [firstCritical] = critical;
  if (critical.length === 1 && firstCritical) return CRITICAL_SUMMARY[firstCritical.code] ?? summaryOf(firstCritical);
  if (critical.length > 1) return `${critical.length} cryptographic contradictions`;
  const signed = findings.some((f) => f.code === 'SIGNATURE_VERIFIED');
  const proven = findings.some((f) => f.code === 'PROVENANCE_VERIFIED');
  const base = signed && proven ? 'signature and SLSA provenance verified' : signed ? 'registry signature verified' : proven ? 'SLSA provenance verified' : undefined;
  const [firstWarn] = warn;
  if (base) return warn.length > 0 ? `${base}, ${plural(warn.length, 'scar')}` : base;
  if (warn.length === 1 && firstWarn) return summaryOf(firstWarn);
  if (warn.length > 1) return `${warn.length} scars, none fatal`;
  return findings.some((f) => f.code === 'UNSIGNED') ? 'no registry signature to verify' : 'nothing to verify';
}
