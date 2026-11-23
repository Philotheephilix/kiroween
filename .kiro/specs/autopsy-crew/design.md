# Design: Autopsy Crew

## Overview
```
              ┌──────────── ExamContext (read-only) ────────────┐
 patient ───▶ │ patient · body? · registry? · patches · bodyOf() │
              └──┬──────────────┬───────────────┬──────────────┬─┘
                 ▼              ▼               ▼              ▼
            byte-diff    script-sniffer    provenance     graph-drift
                 │              │               │              │
                 └──── OrganReport{vote, findings} ×4 ─────────┘
                                   ▼
                       verdict.ts  patientVerdict()
```
Organs run in the fixed order of `CREW` (`cli/src/crew/index.ts`), sequentially per patient, so the live view can light them up one by one. Patients run concurrently.

## Interfaces
```ts
// cli/src/verdict.ts
export function voteFrom(findings: Finding[], examined: boolean): Vote;
export function sortFindings(findings: Finding[]): Finding[];
export function patientVerdict(reports: OrganReport[]): Verdict;
export function overallVerdict(results: PatientResult[], strict: boolean): Verdict;
export function exitCodeFor(verdict: Verdict): number;      // EXIT map in types.ts
export function summarize(results: PatientResult[], durationMs: number): ScanSummary;

// cli/src/crew/*.ts
export const byteDiff: Examiner;        // crew/byte-diff.ts
export const scriptSniffer: Examiner;   // crew/script-sniffer.ts
export const provenance: Examiner;      // crew/provenance.ts
export const graphDrift: Examiner;      // crew/graph-drift.ts
export const CREW: readonly Examiner[]; // crew/index.ts, order above
// shared helpers: crew/shared.ts
export const INSTALL_SCRIPTS: readonly ['preinstall', 'install', 'postinstall'];
export function publishedInstallScripts(m: PackageManifest, files: Set<string> | Map<string, unknown>): Record<string, string>; // includes implicit "node-gyp rebuild" when binding.gyp present & gypfile !== false & no install/preinstall
export function isCodeLike(file: string): boolean;
export function isProbablyText(buf: Buffer): boolean;     // no NUL in first 8 KiB
export function lineDiffExcerpt(before: string, after: string, maxLines?: number): { added: number; removed: number; excerpt: string };
```

## Finding catalogue
| Code | Organ | Severity | Meaning |
|---|---|---|---|
| `FILE_MODIFIED` | byte-diff | critical | Installed bytes differ from the true body |
| `FILE_ADDED` | byte-diff | critical | Code-like file stitched in, package has no install script |
| `FILE_ADDED_DATA` | byte-diff | warn | Non-code file added, package has no install script |
| `FILE_GROWN` | byte-diff | info | Files added by a published install script (aggregated) |
| `FILE_MISSING` | byte-diff | warn | Published files absent from disk (aggregated) |
| `FILE_REPLACED_BY_SYMLINK` | byte-diff | critical | Published file is now a symlink |
| `PATCHED` | byte-diff | warn | Difference exactly explained by a patch-package patch |
| `TRANSPLANT` | byte-diff | warn | File replaced by a byte-identical file of a verified dependency, by a package with an install script |
| `NPM_BIN_SHEBANG_FIXED` | byte-diff | info | npm's bin-links CRLF→LF shebang rewrite |
| `LEDGER_BODY_MISMATCH` | byte-diff | critical | Registry tarball does not match ledger integrity |
| `NO_BODY` | byte-diff | info | True body unavailable (reason given); organ abstains |
| `CACHE_POISONED` | byte-diff | warn | npm cache entry failed verification |
| `INSTALL_SCRIPT_ADDED` | script-sniffer | critical | Lifecycle install script not in the true body |
| `INSTALL_SCRIPT_CHANGED` | script-sniffer | critical | Lifecycle install script differs from the true body |
| `INSTALL_SCRIPT_REMOVED` | script-sniffer | warn | Published install script removed |
| `IMPLICIT_INSTALL_SCRIPT` | script-sniffer | critical | a root `*.gyp` file stitched in → npm would run node-gyp |
| `INSTALL_SCRIPT_PUBLISHED` | script-sniffer | info | True body declares install scripts |
| `SUSPICIOUS_CAPABILITY` | script-sniffer | warn | Altered/added code reaches for secrets/network/processes… |
| `MANIFEST_UNREADABLE` | script-sniffer | warn | Installed package.json missing or invalid |
| `SIGNATURE_VERIFIED` | provenance | info | Registry ECDSA signature valid |
| `SIGNATURE_INVALID` | provenance | critical | Registry signature does not verify |
| `SIGNATURE_UNKNOWN_KEY` | provenance | warn | Signature keyid not in registry keys |
| `UNSIGNED` | provenance | info | No registry signatures |
| `LEDGER_FORGED` | provenance | critical | Ledger integrity ≠ registry integrity |
| `VERSION_UNPUBLISHED` | provenance | warn | Registry 404 for this version |
| `PROVENANCE_VERIFIED` | provenance | info | SLSA provenance bound to this tarball, DSSE valid |
| `PROVENANCE_MISMATCH` | provenance | critical | Provenance subject digest ≠ tarball sha512 |
| `PROVENANCE_SIGNATURE_INVALID` | provenance | critical | DSSE signature invalid for the leaf certificate |
| `ATTESTATION_UNAVAILABLE` | provenance | warn | Attestation URL advertised but unreadable |
| `REGISTRY_UNREACHABLE` | provenance | warn | Network failure; organ abstains |
| `STRAY_PACKAGE` | graph-drift | warn | On disk, not in ledger |
| `PACKAGE_DIR_SYMLINK` | graph-drift | critical | Package folder is a symlink the ledger does not record as a link |
| `IDENTITY_SWAP` | graph-drift | critical | Installed name ≠ ledger name |
| `VERSION_DRIFT` | graph-drift | warn | Installed version ≠ ledger version |
| `INTEGRITY_AMBIGUOUS` | graph-drift | critical | Ledger integrity lists several digests of one algorithm (decoy hash) |
| `NO_INTEGRITY_RECORDED` | graph-drift | warn | Ledger entry lacks integrity |
| `NON_REGISTRY_SOURCE` | graph-drift | info | git/file/link dependency |
| `INSECURE_RESOLVED` | graph-drift | warn | `resolved` uses plain http |
| `ORGAN_ERROR` | any | warn | Unexpected exception inside an organ; it abstains |

## Organ algorithms

### byte-diff
1. No `installed` → abstain. No `body`: `INTEGRITY_MISMATCH` → `LEDGER_BODY_MISMATCH`. Otherwise `NO_BODY` (info) + abstain.
2. For each true-body file: symlink on disk → `FILE_REPLACED_BY_SYMLINK`. Missing → collect. Fingerprints equal → ok. Otherwise try the explanations in order: shebang fix → patch → transplant. If none applies → `FILE_MODIFIED`.
   Files under a bundled `node_modules/` path are read with `installed.read()`.
3. For each installed file not in the true body: patch-created & equal → `PATCHED`. Published install script → collect into `FILE_GROWN`. Code-like → `FILE_ADDED`. Else → `FILE_ADDED_DATA`.
4. Transplant donors: names in the true body's `optionalDependencies` ∪ `dependencies`, resolved with `ctx.resolveDependency`, bodies via `ctx.bodyOf`. Match = any donor file with an equal sha512.
5. Excerpts: `lineDiffExcerpt` (jsdiff `diffLines`), max 12 lines, each ≤ 160 chars, `+ ` / `- ` prefixes. Binary: `binary content changed (a → b bytes)`.

### script-sniffer
Compare `INSTALL_SCRIPTS` (+ `prepare`, `preprepare`, `postprepare` at warn) between `body.manifest.scripts` and `installed.manifest.scripts`. Implicit gyp check per Req 2.2. Capability patterns (case-sensitive regexes, applied only to added lines of altered/added code-like text files not covered by a patch):
| Capability | Pattern examples |
|---|---|
| secrets | `process.env`, `.npmrc`, `.ssh`, `id_rsa`, `.aws/credentials`, `os.homedir()` |
| processes | `child_process`, `execSync(`, `spawn(`, `exec(` |
| network | `https.request`, `http.request`, `http.get`, `https.get`, `fetch(`, `net.connect`, `new WebSocket`, `dns.` |
| dynamic code | `eval(`, `new Function(`, `vm.runIn` |
| hidden payloads | `Buffer.from(… 'base64')`, `atob(`, a base64/hex literal ≥ 200 chars |
| disk writes | `writeFileSync(`, `appendFileSync(`, `writeFile(`, `unlinkSync(`, `rmSync(` |

### provenance
Identity is `body ?? patient` name@version. Ledger integrity is compared only when that identity's version equals the ledger version. Signature message: `${name}@${version}:${dist.integrity}`. Verify with `crypto.verify('sha256', msg, { key: der, format: 'der', type: 'spki' }, sig)`. DSSE PAE: `"DSSEv1 " + len(type) + " " + type + " " + len(body) + " " + body` (lengths in bytes). SLSA v1 source: `predicate.buildDefinition.externalParameters.workflow.{repository,path,ref}` + `resolvedDependencies[0].digest.gitCommit`. v0.2: `predicate.invocation.configSource`. The report states plainly that the Fulcio certificate chain and Rekor inclusion are **not** checked (use `npm audit signatures` for that).

### graph-drift
Pure comparison of `patient.ledger` against `patient.installed.manifest` and the ledger flags. Always examines (never abstains).

## Correctness properties
Implemented in `cli/test/properties/crew.prop.test.ts` and `verdict.prop.test.ts`. Each test names itself `Feature: autopsy-crew, Property N`.

- **Property 1: One condemning organ is enough.** *For any* list of organ reports, if any report contains a critical finding then `patientVerdict` is MONSTER. **Validates: Requirements 5.1, 5.2**
- **Property 2: No false alarms without evidence.** *For any* reports with no critical findings where byte-diff voted `alive`, `patientVerdict` is ALIVE. **Validates: Requirement 5.2**
- **Property 3: Scan verdict is an existential over patients.** *For any* patient results, `overallVerdict(r, s)` is MONSTER iff some patient is MONSTER, for both values of `s`. **Validates: Requirement 5.3**
- **Property 4: A true body passes its own autopsy.** *For any* generated file tree, byte-diff examining an installed body identical to the true body votes `alive` with no warn or critical findings. **Validates: Requirement 1.1**
- **Property 5: Any single-byte stitch is caught and located.** *For any* tree, any file in it and any byte change to that file, byte-diff reports exactly one `FILE_MODIFIED` and it names that file. **Validates: Requirement 1.1**
- **Property 6: Stitched-in code is caught unless an install script explains it.** *For any* tree and any added code-like file, byte-diff reports `FILE_ADDED` (critical) iff the true body declares no install script. **Validates: Requirements 1.2, 1.3**
- **Property 7: Stitched-in install scripts are caught.** *For any* true manifest and any script text injected into `preinstall`/`install`/`postinstall` that differs from the published one, script-sniffer votes `monster`. **Validates: Requirement 2.1**
- **Property 8: Determinism.** *For any* tree, examining the same patient twice, or with map insertion order shuffled, yields deep-equal reports. **Validates: Requirement 5.4**

## Error handling
`examine` never throws. Each organ wraps its body in try/catch, then reports `ORGAN_ERROR` (warn) and abstains.

## Testing strategy
Unit tests build synthetic `Body`/`InstalledBody` objects in memory (no disk, no network) through `test/helpers/bodies.ts`. The provenance organ is tested against a fake `RegistryClient` that serves a manifest signed with a locally generated P-256 key, plus one real-registry integration test (skippable offline).
