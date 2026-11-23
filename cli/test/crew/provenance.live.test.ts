import { describe, expect, it } from 'vitest';
import { provenance } from '../../src/crew/provenance.js';
import type { Patient, RegistryClient } from '../../src/types.js';
import { OFFLINE_TESTS, liveRegistry, makeContext, makeLedgerEntry } from '../helpers/bodies.js';

/**
 * Against the real npm registry. Skipped with DEPGUARD_OFFLINE_TESTS=1.
 * sigstore@5.0.1 carries SLSA v1 provenance from GitHub Actions; is-odd@3.0.1
 * is signed with the registry key that was retired on 2025-01-29.
 */

const SIGSTORE_INTEGRITY = 'sha512-LNdyRQ9ex5Nola93z1Xfm9WewHiy1v3XDH8SVizrWzPcGTuHpi3C5U6EQuCNH7Oo7G3j+16cnNf9Vd3VZxpafA==';
const IS_ODD_INTEGRITY = 'sha512-CQpnWPrDwmP1+SMHXZhtLtJv90yiyVfluGsX5iNCVkrhQtU3TQHsUWPG9wkdk9Lgd5yNpAg9jQEo90CBaXgWMA==';

function patientOf(name: string, version: string, integrity: string): Patient {
  return { id: `node_modules/${name}`, name, version, ledger: makeLedgerEntry({ name, version, integrity }) };
}

/** Wrap a real client and rewrite one attestation document. */
function tamperedAttestations(real: RegistryClient, rewrite: (doc: { attestations: { predicateType: string; bundle: { dsseEnvelope: { payload: string } } }[] }) => void): RegistryClient {
  return {
    ...real,
    registryUrl: real.registryUrl,
    versionManifest: (n, v) => real.versionManifest(n, v),
    keys: () => real.keys(),
    tarball: (u) => real.tarball(u),
    attestations: async (url) => {
      const doc = structuredClone(await real.attestations(url)) as Parameters<typeof rewrite>[0];
      rewrite(doc);
      return doc;
    },
  };
}

describe.skipIf(OFFLINE_TESTS)('provenance against registry.npmjs.org', () => {
  const registry = liveRegistry();

  it('sigstore@5.0.1: registry signature and SLSA provenance verified, with the right repository', async () => {
    const report = await provenance.examine(makeContext({ patient: patientOf('sigstore', '5.0.1', SIGSTORE_INTEGRITY), registry }));
    expect(report.vote).toBe('alive');
    expect(report.summary).toBe('signature and SLSA provenance verified');
    expect(report.findings.map((f) => f.code)).toEqual(['PROVENANCE_VERIFIED', 'SIGNATURE_VERIFIED']);
    const verified = report.findings[0];
    expect(verified?.message).toBe('SLSA provenance: built from https://github.com/sigstore/sigstore-js at 4576519f81b9');
    expect(verified?.detail).toContain('commit: 4576519f81b93bf96bd7457fc7252b8cfa11e67f');
    expect(verified?.detail).toContain('workflow: .github/workflows/release.yml (refs/heads/main)');
    expect(verified?.detail).toMatch(/certificate: URI:https:\/\/github\.com\/sigstore\/sigstore-js\/\.github\/workflows\/release\.yml@refs\/heads\/main/);
    expect(verified?.detail).toContain('not checked: the Fulcio certificate chain and Rekor transparency-log inclusion');
  });

  it('is-odd@3.0.1: verified with the retired registry key, and the message says so', async () => {
    const report = await provenance.examine(makeContext({ patient: patientOf('is-odd', '3.0.1', IS_ODD_INTEGRITY), registry }));
    expect(report.vote).toBe('alive');
    expect(report.summary).toBe('registry signature verified');
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.message).toBe(
      'registry signature verified for is-odd@3.0.1 (signed with retired registry key SHA256:jl3bwswu80PjjokCgh0o2w5c2U4LhQAE57gj9cz1kzA, expires 2025-01-29)',
    );
  });

  it('a forged lockfile integrity is LEDGER_FORGED', async () => {
    const forged = 'sha512-' + Buffer.alloc(64, 7).toString('base64');
    const report = await provenance.examine(makeContext({ patient: patientOf('is-odd', '3.0.1', forged), registry }));
    expect(report.vote).toBe('monster');
    expect(report.findings[0]).toMatchObject({ code: 'LEDGER_FORGED', severity: 'critical', message: 'lockfile integrity for is-odd@3.0.1 contradicts the registry' });
  });

  it('a real provenance statement rewritten to attest another tarball fails twice', async () => {
    const tampered = tamperedAttestations(registry, (doc) => {
      for (const a of doc.attestations) {
        if (!a.predicateType.startsWith('https://slsa.dev/provenance/')) continue;
        const statement = JSON.parse(Buffer.from(a.bundle.dsseEnvelope.payload, 'base64').toString()) as { subject: { digest: { sha512: string } }[] };
        for (const s of statement.subject) s.digest.sha512 = 'ff'.repeat(64);
        a.bundle.dsseEnvelope.payload = Buffer.from(JSON.stringify(statement)).toString('base64');
      }
    });
    const report = await provenance.examine(makeContext({ patient: patientOf('sigstore', '5.0.1', SIGSTORE_INTEGRITY), registry: tampered }));
    expect(report.vote).toBe('monster');
    expect(report.findings.map((f) => f.code)).toEqual(['PROVENANCE_MISMATCH', 'PROVENANCE_SIGNATURE_INVALID', 'SIGNATURE_VERIFIED']);
  });

  it('a version npm never published is VERSION_UNPUBLISHED', async () => {
    const report = await provenance.examine(makeContext({ patient: patientOf('is-odd', '0.0.0-depguard-never', IS_ODD_INTEGRITY), registry }));
    expect(report.findings).toMatchObject([{ code: 'VERSION_UNPUBLISHED', severity: 'warn' }]);
  });
});
