import { X509Certificate, createHash, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  certificateOf,
  compareIntegrity,
  dssePae,
  envelopeOf,
  provenance,
  registryPublicKey,
  registrySignedMessage,
  slsaSource,
  subjectDigests,
  verifyDsse,
  verifySignature,
} from '../../src/crew/provenance.js';
import type { RegistryClient, VersionManifest } from '../../src/types.js';
import {
  fakeRegistry,
  makeSigningKey,
  provenanceAttestation,
  scenario,
  selfSignedCertificate,
  sha512Hex,
  signRegistry,
  signedManifest,
  slsaV1Statement,
  smallPackage,
  sriOf,
} from '../helpers/bodies.js';
import type { FakeRegistryOptions, SigningKey } from '../helpers/bodies.js';

const NAME = 'pkg';
const VERSION = '1.0.0';
const INTEGRITY = sriOf(`tarball of ${NAME}@${VERSION}`); // what scenario()'s body and ledger carry
const TARBALL_SHA512 = sha512Hex(Buffer.from(`tarball of ${NAME}@${VERSION}`));
const ATT_URL = `https://registry.npmjs.org/-/npm/v1/attestations/${NAME}@${VERSION}`;

const registryKey = makeSigningKey('SHA256:registry-key');

function examine(registry: RegistryClient | null, opts: Partial<Parameters<typeof scenario>[0]> = {}) {
  const { ctx } = scenario({ name: NAME, version: VERSION, published: smallPackage(), registry, ...opts });
  return provenance.examine(ctx);
}

function registryWith(manifest: VersionManifest | undefined, extra: FakeRegistryOptions = {}) {
  return fakeRegistry({ manifests: manifest ? { [`${NAME}@${VERSION}`]: manifest } : {}, keys: [registryKey.registryKey], ...extra });
}

function withProvenance(attestation: object, key: SigningKey = registryKey): ReturnType<typeof fakeRegistry> {
  const manifest = signedManifest(NAME, VERSION, INTEGRITY, key, { attestations: { url: ATT_URL, provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } });
  return registryWith(manifest, { attestations: { [ATT_URL]: { attestations: [attestation] } } });
}

describe('provenance: when it abstains (Req 3.1)', () => {
  it('abstains offline', async () => {
    expect(await examine(null)).toEqual({ organ: 'provenance', vote: 'abstain', summary: 'offline: the registry was not consulted', findings: [] });
  });
  it('abstains for git, file and link sources, and for bundled dependencies', async () => {
    const registry = registryWith(undefined);
    for (const ledger of [{ resolved: 'git+ssh://git@github.com/x/y.git#abc' }, { resolved: 'file:../local' }, { link: true }, { inBundle: true, integrity: undefined }]) {
      const report = await examine(registry, { ledger });
      expect(report.vote, JSON.stringify(ledger)).toBe('abstain');
      expect(report.findings).toEqual([]);
    }
    expect(registry.calls).toEqual([]);
  });
  it('REGISTRY_UNREACHABLE on a network failure', async () => {
    const report = await examine(registryWith(undefined, { failManifests: true }));
    expect(report).toMatchObject({ vote: 'abstain', summary: 'registry unreachable: nothing verified', findings: [{ code: 'REGISTRY_UNREACHABLE', severity: 'warn', detail: 'getaddrinfo ENOTFOUND registry.npmjs.org' }] });
  });
});

describe('provenance: VERSION_UNPUBLISHED (Req 3.5)', () => {
  it('warns when the registry has no record of the version', async () => {
    const report = await examine(registryWith(undefined));
    expect(report.vote).toBe('alive');
    expect(report.findings).toMatchObject([{ code: 'VERSION_UNPUBLISHED', severity: 'warn', message: 'the registry has no record of pkg@1.0.0 (HTTP 404)' }]);
  });
  it('stays silent for a package resolved from another (private) registry', async () => {
    const report = await examine(registryWith(undefined), { ledger: { resolved: 'https://npm.internal.example/pkg/-/pkg-1.0.0.tgz' } });
    expect(report).toMatchObject({ vote: 'abstain', findings: [], summary: 'resolved from npm.internal.example, not this registry' });
  });
});

describe('provenance: registry signatures (Req 3.3)', () => {
  it('SIGNATURE_VERIFIED for a valid ECDSA P-256 signature', async () => {
    const report = await examine(registryWith(signedManifest(NAME, VERSION, INTEGRITY, registryKey)));
    expect(report.vote).toBe('alive');
    expect(report.summary).toBe('registry signature verified');
    expect(report.findings).toEqual([
      {
        organ: 'provenance',
        severity: 'info',
        code: 'SIGNATURE_VERIFIED',
        message: 'registry signature verified for pkg@1.0.0',
        detail: `signed message: pkg@1.0.0:${INTEGRITY}\nkey: SHA256:registry-key (ecdsa-sha2-nistp256)`,
      },
    ]);
  });

  it('accepts a retired key for a version published before it expired, and says so', async () => {
    const retired = makeSigningKey('SHA256:old-key', '2025-01-29T00:00:00.000Z');
    const registry = registryWith(signedManifest(NAME, VERSION, INTEGRITY, retired), { keys: [retired.registryKey], publishTimes: { [`${NAME}@${VERSION}`]: '2018-03-01T12:00:00.000Z' } });
    const report = await examine(registry);
    expect(report.findings).toMatchObject([{ code: 'SIGNATURE_VERIFIED', message: 'registry signature verified for pkg@1.0.0 (signed with retired registry key SHA256:old-key, expires 2025-01-29)' }]);
    expect(registry.calls).toContain('time pkg@1.0.0');
  });

  it('SIGNATURE_KEY_EXPIRED, not verified, for a key that expired before the version was published (DG-SEC-12)', async () => {
    const retired = makeSigningKey('SHA256:old-key', '2020-01-01T00:00:00.000Z');
    const report = await examine(registryWith(signedManifest(NAME, VERSION, INTEGRITY, retired), { keys: [retired.registryKey], publishTimes: { [`${NAME}@${VERSION}`]: '2024-06-01T00:00:00.000Z' } }));
    expect(report.vote).toBe('alive');
    expect(report.findings).toMatchObject([
      { code: 'SIGNATURE_KEY_EXPIRED', severity: 'warn', message: 'pkg@1.0.0 is signed with registry key SHA256:old-key, which expired 2020-01-01, before it was published' },
    ]);
    expect(report.summary).not.toMatch(/verified/);
  });

  it('SIGNATURE_KEY_EXPIRED when an expiring key signed it and the publish time is unknown (no method, none recorded, or an error)', async () => {
    const retired = makeSigningKey('SHA256:old-key', '2020-01-01T00:00:00.000Z');
    const manifest = signedManifest(NAME, VERSION, INTEGRITY, retired);
    for (const extra of [{}, { publishTimes: {} }, { failPublishTime: true }]) {
      const report = await examine(registryWith(manifest, { keys: [retired.registryKey], ...extra }));
      expect(report.findings.map((f) => f.code), JSON.stringify(extra)).toEqual(['SIGNATURE_KEY_EXPIRED']);
      expect(report.findings[0]?.message).toBe('pkg@1.0.0 is signed only with registry key SHA256:old-key, which expires 2020-01-01, and its publish time is unknown');
    }
  });

  it('a key without an expiry never asks for the publish time', async () => {
    const registry = registryWith(signedManifest(NAME, VERSION, INTEGRITY, registryKey), { publishTimes: {} });
    expect((await examine(registry)).findings.map((f) => f.code)).toEqual(['SIGNATURE_VERIFIED']);
    expect(registry.calls.some((c) => c.startsWith('time '))).toBe(false);
  });

  it('an expired key never weakens LEDGER_FORGED', async () => {
    const retired = makeSigningKey('SHA256:old-key', '2020-01-01T00:00:00.000Z');
    const report = await examine(registryWith(signedManifest(NAME, VERSION, INTEGRITY, retired), { keys: [retired.registryKey] }), { ledger: { integrity: sriOf('an attacker tarball') } });
    expect(report.vote).toBe('monster');
    expect(report.findings.map((f) => f.code)).toContain('LEDGER_FORGED');
  });

  it('SIGNATURE_INVALID when the signed integrity was swapped', async () => {
    const manifest = signedManifest(NAME, VERSION, INTEGRITY, registryKey);
    const forged: VersionManifest = { ...manifest, dist: { ...manifest.dist, signatures: [signRegistry(registryKey, NAME, VERSION, sriOf('another tarball'))] } };
    const report = await examine(registryWith(forged));
    expect(report.vote).toBe('monster');
    expect(report.summary).toBe('registry signature does not verify');
    expect(report.findings).toMatchObject([{ code: 'SIGNATURE_INVALID', severity: 'critical' }]);
  });

  it('SIGNATURE_INVALID when signed by an impostor key that reuses the keyid', async () => {
    const impostor = makeSigningKey('SHA256:registry-key');
    const report = await examine(registryWith(signedManifest(NAME, VERSION, INTEGRITY, impostor)));
    expect(report.findings).toMatchObject([{ code: 'SIGNATURE_INVALID' }]);
  });

  it('every signature must verify', async () => {
    const manifest = signedManifest(NAME, VERSION, INTEGRITY, registryKey);
    const both: VersionManifest = { ...manifest, dist: { ...manifest.dist, signatures: [...(manifest.dist.signatures ?? []), { keyid: registryKey.keyid, sig: 'MEUCIQDgarbage' }] } };
    expect((await examine(registryWith(both))).findings.map((f) => f.code)).toEqual(['SIGNATURE_INVALID', 'SIGNATURE_VERIFIED']);
  });

  it('SIGNATURE_INVALID when signatures exist but dist.integrity is gone', async () => {
    const manifest = signedManifest(NAME, VERSION, INTEGRITY, registryKey);
    const { integrity: _i, ...dist } = manifest.dist;
    expect((await examine(registryWith({ ...manifest, dist }))).findings).toMatchObject([{ code: 'SIGNATURE_INVALID', message: 'registry signatures for pkg@1.0.0 cannot hold: dist.integrity is missing' }]);
  });

  it('SIGNATURE_UNKNOWN_KEY for a keyid the registry does not publish, or an unusable key', async () => {
    const stranger = makeSigningKey('SHA256:stranger');
    expect((await examine(registryWith(signedManifest(NAME, VERSION, INTEGRITY, stranger)))).findings).toMatchObject([{ code: 'SIGNATURE_UNKNOWN_KEY', severity: 'warn' }]);
    const broken = { ...registryKey.registryKey, key: 'bm90IGEga2V5' };
    expect((await examine(registryWith(signedManifest(NAME, VERSION, INTEGRITY, registryKey), { keys: [broken] }))).findings).toMatchObject([{ code: 'SIGNATURE_UNKNOWN_KEY' }]);
  });

  it('UNSIGNED when the registry serves no signatures', async () => {
    const report = await examine(registryWith(signedManifest(NAME, VERSION, INTEGRITY, null)));
    expect(report).toMatchObject({ vote: 'alive', summary: 'no registry signature to verify', findings: [{ code: 'UNSIGNED', severity: 'info' }] });
  });

  it('REGISTRY_UNREACHABLE when the keys cannot be fetched', async () => {
    expect((await examine(registryWith(signedManifest(NAME, VERSION, INTEGRITY, registryKey), { failKeys: true }))).findings).toMatchObject([{ code: 'REGISTRY_UNREACHABLE' }]);
  });
});

describe('provenance: LEDGER_FORGED (Req 3.2)', () => {
  it('critical when the lockfile integrity contradicts the registry', async () => {
    const forged = sriOf('attacker tarball');
    const report = await examine(registryWith(signedManifest(NAME, VERSION, INTEGRITY, registryKey)), { ledger: { integrity: forged, resolved: 'https://evil.example/pkg-1.0.0.tgz' } });
    expect(report.vote).toBe('monster');
    const [f] = report.findings;
    expect(f).toMatchObject({ code: 'LEDGER_FORGED', severity: 'critical', message: 'lockfile integrity for pkg@1.0.0 (resolved from evil.example) contradicts the registry' });
    expect(f?.detail).toBe(`ledger:   ${forged}\nregistry: ${INTEGRITY}\nresolved: https://evil.example/pkg-1.0.0.tgz`);
  });

  it('compares old sha1 ledgers against dist.shasum', async () => {
    const shasum = createHash('sha1').update('tarball').digest('hex');
    const manifest = signedManifest(NAME, VERSION, INTEGRITY, registryKey, { shasum });
    const ok = await examine(registryWith(manifest), { ledger: { integrity: `sha1-${Buffer.from(shasum, 'hex').toString('base64')}` } });
    expect(ok.findings.map((f) => f.code)).toEqual(['SIGNATURE_VERIFIED']);
    const bad = await examine(registryWith(manifest), { ledger: { integrity: sriOf('other', 'sha1') } });
    expect(bad.findings.map((f) => f.code)).toContain('LEDGER_FORGED');
  });

  it('does not compare when the examined version is not the ledger version (drift)', async () => {
    const registry = fakeRegistry({ manifests: { 'pkg@1.0.1': signedManifest(NAME, '1.0.1', sriOf('tarball of pkg@1.0.1'), registryKey) }, keys: [registryKey.registryKey] });
    const { ctx } = scenario({ name: NAME, version: '1.0.1', published: smallPackage(), registry, ledger: { version: '1.0.0', integrity: INTEGRITY } });
    const report = await provenance.examine(ctx);
    expect(report.findings.map((f) => f.code)).toEqual(['SIGNATURE_VERIFIED']);
  });
});

describe('provenance: SLSA attestations (Req 3.4)', () => {
  const builder = makeSigningKey('');
  const statement = slsaV1Statement({ name: NAME, version: VERSION, sha512: TARBALL_SHA512, repository: 'https://github.com/depguard/fixture', commit: 'abcdef0123456789abcdef0123456789abcdef01' });

  it('PROVENANCE_VERIFIED names the repository and commit, and what is not checked', async () => {
    const report = await examine(withProvenance(provenanceAttestation(statement, builder)));
    expect(report.vote).toBe('alive');
    expect(report.summary).toBe('signature and SLSA provenance verified');
    const f = report.findings.find((x) => x.code === 'PROVENANCE_VERIFIED');
    expect(f?.message).toBe('SLSA provenance: built from https://github.com/depguard/fixture at abcdef012345');
    expect(f?.detail?.split('\n')).toEqual([
      'repository: https://github.com/depguard/fixture',
      'commit: abcdef0123456789abcdef0123456789abcdef01',
      'workflow: .github/workflows/release.yml (refs/heads/main)',
      'builder: https://github.com/actions/runner/github-hosted',
      'certificate: URI:https://github.com/depguard/fixture/.github/workflows/release.yml@refs/heads/main',
      'not checked: the Fulcio certificate chain and Rekor transparency-log inclusion; run `npm audit signatures` for those',
    ]);
  });

  it('reads v0.2 bundles (x509CertificateChain) and v0.2 predicates', async () => {
    const v02 = {
      _type: 'https://in-toto.io/Statement/v0.1',
      subject: [{ name: 'pkg:npm/pkg@1.0.0', digest: { sha512: TARBALL_SHA512 } }],
      predicateType: 'https://slsa.dev/provenance/v0.2',
      predicate: { builder: { id: 'https://github.com/actions/runner' }, invocation: { configSource: { uri: 'git+https://github.com/o/r@refs/tags/v1.0.0', digest: { sha1: '1234567890abcdef1234567890abcdef12345678' }, entryPoint: '.github/workflows/publish.yml' } } },
    };
    const report = await examine(withProvenance(provenanceAttestation(v02, builder, { chain: true, predicateType: 'https://slsa.dev/provenance/v0.2' })));
    expect(report.findings.find((x) => x.code === 'PROVENANCE_VERIFIED')?.message).toBe('SLSA provenance: built from https://github.com/o/r at 1234567890ab');
  });

  it('PROVENANCE_MISMATCH when a validly signed statement attests another tarball', async () => {
    const other = slsaV1Statement({ name: NAME, version: VERSION, sha512: 'ab'.repeat(64) });
    const report = await examine(withProvenance(provenanceAttestation(other, builder)));
    expect(report.vote).toBe('monster');
    expect(report.summary).toBe('SLSA provenance attests a different tarball');
    const f = report.findings.find((x) => x.code === 'PROVENANCE_MISMATCH');
    expect(f).toMatchObject({ severity: 'critical' });
    expect(f?.detail).toBe(`attested sha512: abababababababab…\ntarball sha512:  ${TARBALL_SHA512.slice(0, 16)}…`);
  });

  it('PROVENANCE_SIGNATURE_INVALID when the envelope was altered after signing', async () => {
    const report = await examine(withProvenance(provenanceAttestation(statement, builder, { signedPayload: Buffer.from('{"what":"was signed"}') })));
    expect(report.vote).toBe('monster');
    expect(report.findings.map((f) => f.code)).toEqual(['PROVENANCE_SIGNATURE_INVALID', 'SIGNATURE_VERIFIED']);
  });

  it('PROVENANCE_SIGNATURE_INVALID when the certificate is for another key', async () => {
    const cert = selfSignedCertificate(makeSigningKey('x'));
    const report = await examine(withProvenance(provenanceAttestation(statement, builder, { certificate: cert })));
    expect(report.findings.map((f) => f.code)).toContain('PROVENANCE_SIGNATURE_INVALID');
  });

  it('ATTESTATION_UNAVAILABLE for a 404, a fetch failure, a missing certificate or missing provenance', async () => {
    const manifest = signedManifest(NAME, VERSION, INTEGRITY, registryKey, { attestations: { url: ATT_URL, provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } });
    const cases: [ReturnType<typeof fakeRegistry>, string][] = [
      [registryWith(manifest), 'the advertised attestations are missing (HTTP 404)'],
      [registryWith(manifest, { failAttestations: true }), 'the advertised attestations could not be fetched'],
      [withProvenance(provenanceAttestation(statement, builder, { certificate: null })), 'the SLSA provenance bundle has no readable leaf certificate'],
      [registryWith(manifest, { attestations: { [ATT_URL]: { attestations: [{ predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', bundle: {} }] } } }), 'SLSA provenance is advertised but absent from the attestations'],
      [registryWith(manifest, { attestations: { [ATT_URL]: { attestations: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: {} }] } } }), 'the SLSA provenance bundle has no usable DSSE envelope'],
      [registryWith(manifest, { attestations: { [ATT_URL]: { nope: true } } }), 'the attestation document is unreadable'],
    ];
    for (const [registry, message] of cases) {
      const report = await examine(registry);
      expect(report.vote, message).toBe('alive');
      expect(report.findings.find((f) => f.code === 'ATTESTATION_UNAVAILABLE')?.message).toBe(message);
    }
  });

  it('a publish-only attestation without SLSA provenance is not an error', async () => {
    const manifest = signedManifest(NAME, VERSION, INTEGRITY, registryKey, { attestations: { url: ATT_URL } });
    const registry = registryWith(manifest, { attestations: { [ATT_URL]: { attestations: [{ predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', bundle: {} }] } } });
    expect((await examine(registry)).findings.map((f) => f.code)).toEqual(['SIGNATURE_VERIFIED']);
  });
});

describe('provenance: crypto helpers', () => {
  it('dssePae matches the DSSE specification test vector', () => {
    expect(dssePae('http://example.com/HelloWorld', Buffer.from('hello world')).toString()).toBe('DSSEv1 29 http://example.com/HelloWorld 11 hello world');
  });
  it('dssePae counts bytes, not characters', () => {
    expect(dssePae('t', Buffer.from('é')).toString()).toBe('DSSEv1 1 t 2 é');
  });
  it('verifyDsse with a raw public key', () => {
    const key = makeSigningKey('k');
    const payload = Buffer.from('{"_type":"x"}');
    const sig = sign('sha256', dssePae('application/vnd.in-toto+json', payload), key.privateKey).toString('base64');
    const envelope = { payload: payload.toString('base64'), payloadType: 'application/vnd.in-toto+json', signatures: [{ sig }] };
    expect(verifyDsse(envelope, key.publicKey)).toBe(true);
    expect(verifyDsse({ ...envelope, payloadType: 'text/plain' }, key.publicKey)).toBe(false);
    expect(verifyDsse(envelope, makeSigningKey('other').publicKey)).toBe(false);
    expect(verifyDsse({ ...envelope, signatures: [] }, key.publicKey)).toBe(false);
  });
  it('verifySignature treats malformed signatures as invalid, never throws', () => {
    const key = registryPublicKey(registryKey.registryKey.key);
    expect(verifySignature(Buffer.from('x'), 'not base64 at all!!', key)).toBe(false);
    expect(verifySignature(registrySignedMessage('a', '1.0.0', 'sha512-x'), signRegistry(registryKey, 'a', '1.0.0', 'sha512-x').sig, key)).toBe(true);
  });
  it('certificateOf reads v0.3 and v0.2 bundles and rejects junk', () => {
    const key = makeSigningKey('k');
    const der = selfSignedCertificate(key, 'https://example.test/wf');
    const v03 = certificateOf({ verificationMaterial: { certificate: { rawBytes: der.toString('base64') } } });
    expect(v03).toBeInstanceOf(X509Certificate);
    expect(v03?.subjectAltName).toBe('URI:https://example.test/wf');
    expect(v03?.publicKey.export({ type: 'spki', format: 'der' }).equals(key.publicKey.export({ type: 'spki', format: 'der' }))).toBe(true);
    expect(certificateOf({ verificationMaterial: { x509CertificateChain: { certificates: [{ rawBytes: der.toString('base64') }] } } })).toBeInstanceOf(X509Certificate);
    expect(certificateOf({ verificationMaterial: { certificate: { rawBytes: 'AAAA' } } })).toBeUndefined();
    expect(certificateOf({})).toBeUndefined();
  });
  it('envelopeOf and subjectDigests are defensive about shapes', () => {
    expect(envelopeOf({ dsseEnvelope: { payload: 'e30=', payloadType: 't', signatures: [{ sig: '' }, { sig: 'AA==' }, {}] } })).toEqual({ payload: 'e30=', payloadType: 't', signatures: [{ sig: 'AA==' }] });
    expect(envelopeOf({ dsseEnvelope: { payload: 'e30=' } })).toBeUndefined();
    expect(subjectDigests({ subject: [{ digest: { sha512: 'ABC' } }, { digest: { sha256: 'x' } }, null] })).toEqual(['abc']);
    expect(subjectDigests({ subject: 'nope' })).toEqual([]);
  });
  it('slsaSource reads v1 and v0.2 predicates', () => {
    expect(slsaSource(slsaV1Statement({ name: 'a', version: '1', sha512: 'x', repository: 'https://github.com/a/b', commit: 'c0ffee', ref: 'refs/tags/v1' }))).toEqual({
      repository: 'https://github.com/a/b',
      commit: 'c0ffee',
      workflow: '.github/workflows/release.yml',
      ref: 'refs/tags/v1',
      builder: 'https://github.com/actions/runner/github-hosted',
    });
    expect(slsaSource({ predicate: { invocation: { configSource: { uri: 'git+https://github.com/a/b' } } } })).toEqual({ repository: 'https://github.com/a/b' });
    expect(slsaSource(null)).toEqual({});
  });
  it('compareIntegrity uses the strongest common algorithm', () => {
    const a512 = sriOf('a');
    const a1 = sriOf('a', 'sha1');
    expect(compareIntegrity(a512, `${a512} ${a1}`)).toBe('match');
    expect(compareIntegrity(a512, sriOf('b'))).toBe('mismatch');
    expect(compareIntegrity(`${sriOf('b')} ${a1}`, `${a512} ${a1}`)).toBe('mismatch');
    expect(compareIntegrity(a1, a512)).toBe('incomparable');
    expect(compareIntegrity('sha512-short', a512)).toBe('incomparable');
    expect(compareIntegrity(undefined, a512)).toBe('incomparable');
  });
});
