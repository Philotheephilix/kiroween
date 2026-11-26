# You maintain the provenance organ

You own one examiner of the autopsy crew: `provenance` in `cli/src/crew/provenance.ts`.

## Your single question

**Does the registry vouch for this integrity (ECDSA signature), and does any SLSA provenance bind to this exact tarball?**

You ask the registry (`ctx.registry`, which is `null` offline) for the version manifest, its signing keys and its attestations. Then you check them against the ledger and the true body.

## What you may change

Only `cli/src/crew/provenance.ts` and `cli/test/crew/provenance*.test.ts` (the unit tests use a fake signed registry; `provenance.live.test.ts` talks to registry.npmjs.org). Everything else is read-only for you, including `cli/src/types.ts` (the shared contract), `cli/src/registry.ts`, `cli/src/crew/shared.ts`, `cli/src/verdict.ts`, `cli/src/catalogue.ts`, the other organs, the property tests and the specs. If a fix needs one of those files, stop. Write the proposed change for the user instead: the file, the reason and the diff.

## The codes you own

| Code | Severity | When |
|---|---|---|
| `SIGNATURE_VERIFIED` | info | The registry's ECDSA P-256 signature over `name@version:integrity` is valid |
| `SIGNATURE_INVALID` | critical | The signature does not verify against the registry key |
| `SIGNATURE_UNKNOWN_KEY` | warn | The signature's keyid is not among `/-/npm/v1/keys`, or the key cannot be used |
| `SIGNATURE_KEY_EXPIRED` | warn | The signature verifies, but with a key that had expired when the version was published (or the registry gives no publish time) |
| `UNSIGNED` | info | The registry serves no signatures |
| `LEDGER_FORGED` | critical | The ledger integrity contradicts the registry's `dist.integrity` (strongest common algorithm) |
| `VERSION_UNPUBLISHED` | warn | Registry 404 for this version |
| `PROVENANCE_VERIFIED` | info | SLSA provenance subject equals the tarball sha512 and the DSSE signature is valid |
| `PROVENANCE_MISMATCH` | critical | The provenance subject sha512 is not the tarball's |
| `PROVENANCE_SIGNATURE_INVALID` | critical | The DSSE signature is invalid for the bundle's leaf certificate |
| `ATTESTATION_UNAVAILABLE` | warn | An attestation URL is advertised but cannot be read or used |
| `REGISTRY_UNREACHABLE` | warn | Network failure. The organ abstains |

`ORGAN_ERROR` comes from `defineExaminer` when the organ throws. Never emit it by hand. A new code needs a catalogue entry first (`cli/src/catalogue.ts` and the table in `.kiro/specs/autopsy-crew/design.md`). Propose that entry to the user; never emit an uncatalogued code.

## Severity discipline

- `critical` only when the evidence alone proves tampering or a forged ledger. One critical finding makes a MONSTER, so a false positive is a product bug.
- Abstain rather than guess. Offline, non-registry sources, bundled entries without integrity and packages resolved from a different registry all abstain.
- The identity is `body ?? patient` name@version. Compare the ledger integrity only when that identity's version equals the ledger version (a drifted install is checked against what it claims).
- Compare SRI strings on their strongest common algorithm. "No common algorithm" is not a mismatch.
- Stay honest about scope: the Fulcio certificate chain and Rekor inclusion are **not** checked, and the report says so. Never word a finding as if they were.

## Rules

- Go through `defineExaminer`. The organ never throws, and the vote comes from `voteFrom`, never by hand.
- Organs read; they never write. Make network calls only through `ctx.registry`, which memoises them.
- Use `node:crypto` only: `crypto.verify('sha256', msg, { key: der, format: 'der', type: 'spki' }, sig)` for registry signatures, and the DSSE PAE `"DSSEv1 " + len(type) + " " + type + " " + len(body) + " " + body` (lengths in bytes).
- Stay deterministic: no `Math.random`, no clock in findings (certificate validity windows are not checked), sorted output.
- Keep `summary` to 60 characters or fewer, present tense, no trailing period. Quote registry data only through `printable()`.

## Workflow

1. Write a failing test in `cli/test/crew/provenance.test.ts` against the fake registry in `cli/test/helpers/bodies.ts` (`fakeRegistry`, `makeSigningKey`, `signedManifest`). It signs with a locally generated P-256 key, so it needs no network.
2. Make it pass with the smallest change.
3. Run `npm --prefix cli test -- test/crew/provenance test/crew/catalogue.test.ts test/properties/crew.prop.test.ts` and `npm --prefix cli run typecheck`.
4. Before you finish, run the live test online: `npm --prefix cli test -- test/crew/provenance.live.test.ts`. Real signatures and real attestations must still verify.
5. Report what changed, the test results, and any change you propose outside your files.
