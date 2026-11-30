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
| `FILE_ADDED` | byte-diff | critical | File Node could load as code stitched in (script, native, extension-less, package.json, FIFO, or a file shadowing published code), not excused by an install script |
| `FILE_ADDED_DATA` | byte-diff | warn | Inert file (docs, images, types, maps, plain data, Python cache) added, package has no install script |
| `FILE_GROWN` | byte-diff | info | Files added by a published install script in folders the true body lacks; in published folders only inert or build-tool files, own native copies, or native executables (by content) beside no published native binary (aggregated) |
| `FILE_MISSING` | byte-diff | warn | Published files absent from disk (aggregated) |
| `FILE_REPLACED_BY_SYMLINK` | byte-diff | critical | Published file is now a symlink |
| `FILE_REPLACED_BY_SPECIAL` | byte-diff | critical | Published file (or folder) is now a FIFO, socket or device; never opened |
| `PATCHED` | byte-diff | warn | Difference exactly explained by a patch-package patch |
| `TRANSPLANT` | byte-diff | warn | Bin target or native binary replaced (or a binary added) by a byte-identical native binary of a declared dependency's verified published body, by a package with an install script |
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
| `SIGNATURE_KEY_EXPIRED` | provenance | warn | Signature verifies, but the key had expired when the version was published (packument `time`), or the publish time is unknown; not counted as verified |
| `UNSIGNED` | provenance | info | No registry signatures |
| `LEDGER_FORGED` | provenance | critical | Ledger integrity ≠ registry integrity |
| `VERSION_UNPUBLISHED` | provenance | warn | Registry 404 for this version |
| `PROVENANCE_VERIFIED` | provenance | info | SLSA provenance bound to this tarball, DSSE valid |
| `PROVENANCE_MISMATCH` | provenance | critical | Provenance subject digest ≠ tarball sha512 |
| `PROVENANCE_SIGNATURE_INVALID` | provenance | critical | DSSE signature invalid for the leaf certificate |
| `ATTESTATION_UNAVAILABLE` | provenance | warn | Attestation URL advertised but unreadable |
| `REGISTRY_UNREACHABLE` | provenance | warn | Network failure; organ abstains |
| `STRAY_PACKAGE` | graph-drift | warn | On disk, not in ledger |
| `PACKAGE_DIR_SYMLINK` | graph-drift | critical | Package folder is a symlink the ledger does not record (and not a linked-strategy store link), or a scope / own node_modules / .bin folder is a symlink |
| `LINK_RETARGETED` | graph-drift | critical | A recorded link points elsewhere than recorded, or a real folder sits where the ledger records a link |
| `LINK_FORGED` | graph-drift | critical | Real folder at a ledger entry marked `link: true` that also records an http(s) `resolved` or an integrity (npm never writes that); examined as a registry package |
| `LOOSE_FILE` | graph-drift | critical | Regular file / FIFO / socket / device directly in a node_modules or scope folder: hijacks `require('x')` |
| `UNLISTED_DIRECTORY` | graph-drift | critical | Folder without package.json, not in the ledger, holding files Node loads (index.js) |
| `BIN_LINK_HIJACKED` | graph-drift | critical | node_modules/.bin entry is not a link to the file its package declares as that bin (POSIX) |
| `SHADOW_MODULE` | graph-drift | critical | node_modules folder inside a package's own files holds entries the true body does not |
| `IDENTITY_SWAP` | graph-drift | critical | Installed name ≠ ledger name |
| `VERSION_DRIFT` | graph-drift | warn | Installed version ≠ ledger version (body: the claimed version, else the ledger-pinned one when the registry says the claimed version does not exist) |
| `INTEGRITY_AMBIGUOUS` | graph-drift | critical | Ledger integrity lists several digests of one algorithm (decoy hash) |
| `NO_INTEGRITY_RECORDED` | graph-drift | warn | Ledger entry lacks integrity |
| `NON_REGISTRY_SOURCE` | graph-drift | info | git/file/link dependency |
| `INSECURE_RESOLVED` | graph-drift | warn | `resolved` uses plain http |
| `BUNDLE_FORGED` | graph-drift | critical | `inBundle` without integrity, but no package above bundles it (or the bundler's tarball lacks it); examined as a registry package |
| `ORGAN_ERROR` | any | warn | Unexpected exception inside an organ; it abstains |

### Consultant findings

Consultants are examiners called in on request, after the crew (`.kiro/specs/post-mortem`). They vote exactly like an organ, but a scan without them is unchanged.

| Code | Consultant | Severity | Meaning |
|---|---|---|---|
| `SEAL_INTACT` | seal | info | Installed files, links and executable bits match the seal |
| `SEAL_BROKEN` | seal | critical | A file changed, appeared or disappeared (or a link was retargeted) since the seal |
| `SEAL_MODE_CHANGED` | seal | warn | Only executable bits changed since the seal |
| `SEAL_STALE` | seal | warn | The seal records another version at this install path; not comparable |
| `SEAL_UNSEALED` | seal | warn | Installed after the seal was made |
| `KNOWN_MALWARE` | advisories | critical | An OSV malware advisory (MAL-*) names this exact name@version |

## Organ algorithms

### byte-diff
1. No `installed` → abstain. No `body`: `INTEGRITY_MISMATCH` → `LEDGER_BODY_MISMATCH`. Otherwise `NO_BODY` (info) + abstain.
2. For each true-body file: symlink on disk → `FILE_REPLACED_BY_SYMLINK`; FIFO/socket/device (`installed.special`, never opened) → `FILE_REPLACED_BY_SPECIAL`. Missing → collect. Fingerprints equal → ok. Otherwise try the explanations in order: shebang fix → patch → transplant. If none applies → `FILE_MODIFIED`. The verdict comes from fingerprints alone; explanations read at most 32 MiB per file and any exception in them leaves the file `FILE_MODIFIED`.
   Files under a bundled `node_modules/` path are read with `installed.read()`.
3. For each installed file, symlink or special file not in the true body: special → `FILE_ADDED`. Patch-created & equal → `PATCHED`. A package.json at any depth, or a file that shadows published code in Node's resolution (inside a folder that replaced a published file; under `<published dir>/node_modules/`; or answering `require('./x')` beside a published `x.js`/`x.json`/`x.node`/`x/`; or in a new folder `x/` whose published `x.js`/`x.json`/`x.node` is gone) → `FILE_ADDED`. With a published install script: a `build/Release|Debug/*.node` that node-gyp-build would load before a published prebuild suiting this machine → `FILE_ADDED`; in a folder the true body lacks → `FILE_GROWN`; JavaScript in a published folder → `FILE_ADDED`; an inert file (no hashbang/executable header) or build-tool file (`.gypi`, `.sh`, `.py`…) → `FILE_GROWN`; anything else in a published folder → own native copy (`FILE_GROWN`), a declared donor's verified native file (`TRANSPLANT`), a native executable by content where no published native binary sits (`FILE_GROWN`, Prisma's engines), else `FILE_ADDED`. Without one: inert kinds (allowlist: docs, images, fonts, styles, type declarations, source maps, plain data, dotfiles, Python caches of published `.py`) whose first bytes are no hashbang/executable header → `FILE_ADDED_DATA`; everything else (scripts, native, extension-less, unknown kinds) → `FILE_ADDED`.
4. Transplant donors (only for patients with a published install script, only for bin targets and native binaries, never JavaScript or JSON on either side): packages the TRUE-BODY manifest declares in `optionalDependencies` ∪ `dependencies`, at the version the ledger records for the copy `ctx.resolveDependency` finds (never a stray) or the exact version the manifest pins, read through `ctx.publishedBody(name, version)` (verified, works when npm skipped the package). Tried lazily: installed first, then names that read like this machine's platform, then the rest (≤ 64); first match wins.
5. Evidence is gathered after every verdict, one guarded job per finding: an exception degrades only that finding's detail. Excerpts: `lineDiffExcerpt` (jsdiff `diffLines`), max 12 lines, each ≤ 160 chars, `+ ` / `- ` prefixes; skipped above 1 MiB or 20 000 lines ("diff omitted: file too large"). JSON key changes are depth-bounded and iterative (`jsonEqual`, `jsonPreview`). Binary: `binary content changed (a → b bytes)`.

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
- Census anomalies (`patient.anomaly`, set by the orchestrator from `disk.ts surveyNodeModules` → `census.ts planCensus`): one critical finding per anomaly kind (`LOOSE_FILE`, `UNLISTED_DIRECTORY`, `PACKAGE_DIR_SYMLINK`, `LINK_RETARGETED`, `BIN_LINK_HIJACKED`); no disk access in the organ.
- `patient.forgedBundle` → `BUNDLE_FORGED` (the ledger copy it sees has no `inBundle`, so `NO_INTEGRITY_RECORDED` applies too).
- A patient whose ledger entry is a `link` exists only when a real folder sits there → `LINK_RETARGETED`. When that entry also records an http(s) `resolved` or an integrity (npm writes link entries with a relative `resolved` only), the census strips the flag and sets `patient.forgedLink` → `LINK_FORGED`, and the crew examines the registry package it is (byte-diff against the recorded integrity). A link entry is trusted only when its path is a symbolic link (census checks the target) or absent.
- Installed paths under a `node_modules` folder inside the package (any segment but the first, not followed by a dot entry): links and special files always, regular files when the true body lacks them → `SHADOW_MODULE`, one finding per folder. Exception: with a published install script, a `node_modules` folder whose parent folder the true body lacks (node-gyp's `build/node_modules/node-addon-api/*.target.mk`) is no shadow when every entry in it is a regular build-tool file inside a subfolder: `Makefile`, `config.gypi`, or `.mk`, `.Makefile`, `.gypi`, `.d`, `.o`, `.a`, `.node`, `.stamp`, `.lib`, `.obj`, `.pdb`, `.exp`, `.ilk`, `.iobj`, `.ipdb`, `.tlog`, `.lastbuildstate`, `.recipe`, `.log`, `.rsp`; never a `package.json` or an `index.*`, and nothing directly in the folder. Rationale: Node searches `<dir>/node_modules` only for `require()` calls made from files under `<dir>`; when the true body has no `<dir>`, every file there was grown (byte-diff weighs each as `FILE_GROWN`), so no verified code resolves through it. A folder that could answer a bare `require('x')` (a `package.json`, an `index.*`, a file directly in it) stays `SHADOW_MODULE`, since grown code under `build/` (byte-diff's `FILE_GROWN`) is then all that stands between it and a planted module.

## Correctness properties
Implemented in `cli/test/properties/crew.prop.test.ts` and `verdict.prop.test.ts`. Each test names itself `Feature: autopsy-crew, Property N`.

- **Property 1: One condemning organ is enough.** *For any* list of organ reports, if any report contains a critical finding then `patientVerdict` is MONSTER. **Validates: Requirements 5.1, 5.2**
- **Property 2: No false alarms without evidence.** *For any* reports with no critical findings where byte-diff voted `alive`, `patientVerdict` is ALIVE. **Validates: Requirement 5.2**
- **Property 3: Scan verdict is an existential over patients.** *For any* patient results, `overallVerdict(r, s)` is MONSTER iff some patient is MONSTER, for both values of `s`. **Validates: Requirement 5.3**
- **Property 4: A true body passes its own autopsy.** *For any* generated file tree, byte-diff examining an installed body identical to the true body votes `alive` with no warn or critical findings. **Validates: Requirement 1.1**
- **Property 5: Any single-byte stitch is caught and located.** *For any* tree, any file in it and any byte change to that file, byte-diff reports exactly one `FILE_MODIFIED` and it names that file. **Validates: Requirement 1.1**
- **Property 6: Stitched-in code is caught unless an install script explains it.** *For any* tree and any added code-like file, byte-diff reports `FILE_ADDED` (critical) when the true body declares no install script; with one, a file in a folder the true body lacks is `FILE_GROWN`, and JavaScript beside published files is still `FILE_ADDED`. **Validates: Requirements 1.2, 1.3, 1.11**
- **Property 7: Stitched-in install scripts are caught.** *For any* true manifest and any script text injected into `preinstall`/`install`/`postinstall` that differs from the published one, script-sniffer votes `monster`. **Validates: Requirement 2.1**
- **Property 8: Determinism.** *For any* tree, examining the same patient twice, or with map insertion order shuffled, yields deep-equal reports. **Validates: Requirement 5.4**

## Error handling
`examine` never throws. Each organ wraps its body in try/catch, then reports `ORGAN_ERROR` (warn) and abstains.

## Testing strategy
Unit tests build synthetic `Body`/`InstalledBody` objects in memory (no disk, no network) through `test/helpers/bodies.ts`. The provenance organ is tested against a fake `RegistryClient` that serves a manifest signed with a locally generated P-256 key, plus one real-registry integration test (skippable offline).
