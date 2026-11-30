# Design: Post-mortem (SARIF, seal, advisories)

## Consultants
```ts
// cli/src/types.ts
export type ConsultId = 'seal' | 'advisories';
export type ExaminerId = OrganId | ConsultId;      // Finding.organ, OrganReport.organ, Examiner.organ
interface ScanOptions { consultants?: readonly Examiner[] }   // run after CREW, same Examiner contract
interface ScanResult { seal?: SealReference; advisories?: AdvisoryReference }
```
`scan.ts` examines `[...CREW, ...consultants]` for each patient; `verdict.ts` is unchanged, so a consultant votes exactly like an organ: one critical finding makes a MONSTER, and an UNKNOWN body (no true body) stays UNKNOWN unless something condemns it. The CLI builds the consultants (`prepareConsults` in `cli.ts`) and decorates the result with `seal` and `advisories` afterwards. `scan()` itself never reads a seal or calls OSV.

## SARIF (`cli/src/render/sarif.ts`)
```ts
export function toSarif(result: ScanResult, opts?: { base?: string; lockfileText?: string }): unknown; // pure
export function lockfileLine(text: string | undefined, id: string): number; // line of `"<id>": {`, or 1
export const UNKNOWN_RULE = 'UNKNOWN_BODY';
```
Rules come from `FINDING_CODES` and `CATALOGUE`. The primary location is the lockfile line, because the lockfile is the one piece of evidence that lives in the repository; `node_modules/<id>/<file>` is a related location. The fingerprint is sha256(code, install path, file, organ). `cli.ts` passes `base` = realpath(`$GITHUB_WORKSPACE` or cwd) and writes with `safeJson`.

## Seal (`cli/src/consult/seal.ts`)
```ts
export const SEAL_FORMAT = 'dependency-guard-seal/1';
export interface SealedPackage { name; version; verdict /* ALIVE or UNKNOWN */; digest /* sha512 SRI of the listing */; files: Record<string, string> /* path → 16 hex of sha512 */; executable: string[]; links: Record<string, string>; special: string[] }
export interface SealFile { format; tool; sealedAt; lockfile; lockfileIntegrity; packages: Record<string, SealedPackage> /* by install path */; digest: string }
export function sealRecorder(): Examiner & { snapshots };        // reads each installed body once while `seal` scans
export function buildSeal(result, snapshots): SealFile;
export function canonicalJson(value): string;                    // sorted keys, no whitespace
export function sealDigest(seal): string;                        // sha512 of canonicalJson(seal without digest)
export function writeSeal(file, seal): void;                     // temp file + rename, readable key order
export function readSeal(file, pinned?): SealFile;               // shape, 256 MiB cap, digest, pin → GateError
export function sealExaminer(seal): Examiner;                    // SEAL_* findings
```
The per-package digest covers the canonical listing (sorted paths with full sha512, size and executable bit, link targets, special files), so a byte, a mode, a link or an added file each changes it. Short hashes (16 hex of sha512) keep the seal small while naming the changed file; the package digest is the full sha512. The whole-seal digest makes a hand edit detectable, and `--seal-digest` lets CI pin the seal it trusts, so an attacker who can rewrite `node_modules` and the seal file in the same checkout still cannot pass.

## Advisories (`cli/src/consult/advisories.ts`)
```ts
export function createAdvisoryClient(opts?: { url?; fetch?; timeoutMs? }): AdvisoryClient; // prefetch(pairs), malware(name, version), checked
export function ledgerPairs(ledger): [string, string][];          // registry entries only
export function advisoryExaminer(client, flagged?): Examiner;     // KNOWN_MALWARE
export function isMalwareId(id): boolean;                         // /^MAL-\d{4}-\d+$/
```
`POST /v1/querybatch` returns ids only; a malware id's one-line summary comes from `GET /v1/vulns/{id}` (best effort: the finding stands without it). Lookups are memoised per name@version; a package not prefetched (a stray, a drifted version) is looked up alone. 429 and 5xx are retried twice with back-off; any other failure is an `AdvisoryError`, which the CLI turns into exit 2.

## Finding codes
The six codes (`SEAL_INTACT`, `SEAL_BROKEN`, `SEAL_MODE_CHANGED`, `SEAL_STALE`, `SEAL_UNSEALED`, `KNOWN_MALWARE`) are in the catalogue table of the autopsy-crew design under "Consultant findings", so `catalogue.test.ts` holds `catalogue.ts` to them like every other code, and `explain_finding` answers for them.

## Output
`formatConsults()` in `render/report.ts` adds one line per consultant under the verdict line (`⚱ seal …`, `⚑ advisories …`); `render/github.ts` adds the same sentences to the step summary. The next step names the consultant that condemned when no organ did.
