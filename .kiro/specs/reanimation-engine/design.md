# Design: Reanimation Engine

## Overview
Five small modules turn dead sources into two comparable fingerprints per package: the **true body** (`Body`) and the **installed body** (`InstalledBody`). Both are defined in `cli/src/types.ts`.

```
package-lock.json ─▶ lockfile.ts ─▶ Ledger ──────────────────────────┐
                                                                     ▼
npm cache (_cacache) ─▶ cache.ts ─┐                          reanimate.ts ─▶ Body (verified)
registry tarball ─▶ registry.ts ──┴─▶ sri.ts (verify) ─▶ tarball.ts ─┘
node_modules/<pkg> ─▶ disk.ts ─▶ InstalledBody
patches/*.patch ─▶ patches.ts ─▶ PackagePatch[]
```

## Module interfaces (exported, exact)

### `sri.ts`
```ts
export type Algorithm = 'sha512' | 'sha384' | 'sha256' | 'sha1';
export interface Hash { algorithm: Algorithm; digest: Buffer }
export function parseSri(sri: string): Hash[];               // order preserved; junk ignored
export function strongest(hashes: Hash[]): Algorithm | undefined; // sha512 > sha384 > sha256 > sha1
export function sriOf(data: Buffer, algorithm?: Algorithm): string; // default sha512, "sha512-<b64>"
export function verifySri(data: Buffer, sri: string): boolean;   // Req 2.2
export function compareSri(a: string, b: string): 'match' | 'mismatch' | 'incomparable'; // Req 2.3
export function sha512Hex(data: Buffer): string;
export function shasumToSri(hexSha1: string): string;         // "sha1-<b64>"
```

### `tarball.ts`
```ts
export interface TarballIndex {
  files: Map<string, FileFingerprint>;      // package-relative path → fingerprint
  skipped: { path: string; reason: 'unsafe-path' | 'link' | 'empty-path' }[];
}
export function indexTarball(tgz: Buffer): TarballIndex;           // throws TarballError on corrupt input
export function extractFile(tgz: Buffer, file: string): Buffer | undefined; // last entry wins
export function normalizeEntryPath(raw: string): string | null;    // strip 1st component; null if unsafe/empty
```
Size caps: `MAX_INFLATED_BYTES` (1 GiB, option `maxInflatedBytes`) and `MAX_ENTRY_BYTES` (512 MiB, option `maxEntryBytes`). `inflateTarball(tgz)` (async) returns an `InflatedTar` that `indexTarball`/`extractFile` read as is, never inflating again. Raw `Buffer` input is inflated once.
Implementation: `zlib.gunzipSync` when bytes start with `1f 8b`, into one buffer of the size the gzip trailer declares (`chunkSize` = size + 1, `maxOutputLength` = size). A trailer above the cap is refused before inflating. A stream that inflates past its trailer (several members, trailing data) is first counted by a streaming `createGunzip` pass that keeps nothing and aborts at the cap, then inflated into its exact size. Walk 512-byte headers. Size is octal, or base-256 when the high bit is set. Honour pax `x` (per-entry) and `g` (global) `path`/`size` records and GNU `L` long names. Typeflags `0`, `\0` and `7` are files. `1`/`2` are links (skipped and recorded). Everything else is ignored. Stop at two zero blocks or end of buffer. A header checksum failure throws `TarballError`.

### `lockfile.ts`
```ts
export class LedgerError extends Error {}
export function findLockfile(dir: string): string | undefined;
export function readLedger(dir: string): Ledger;                    // Req 1
export function parseLedger(json: unknown, lockfilePath: string, root: string): Ledger; // pure
export function nameFromPath(lockPath: string): string;
```

### `disk.ts`
```ts
export async function readInstalled(dir: string): Promise<InstalledBody | undefined>; // undefined if absent / not a dir
export function listInstalledPackages(root: string): string[];      // ids, sorted
```
Walk with `fs.readdir(withFileTypes)` and `lstat`. Never `stat` through links. A directory counts as a package iff it contains `package.json`. Scope directories (`@x`) are descended. `node_modules/.bin`, `.cache`, `.package-lock.json` and any dot-entry are skipped. Nested packages are found under `<pkg>/node_modules/`.

### `cache.ts`
```ts
export function defaultCacheDir(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, home?: string): string;
export function cachePathFor(cacheDir: string, hash: Hash): string;
export function readFromCache(cacheDir: string, integrity: string): { data?: Buffer; poisoned: boolean };
```
`defaultCacheDir` returns `env.npm_config_cache`, or `%LOCALAPPDATA%/npm-cache` on win32, or `~/.npm`. `readFromCache` tries every parsed hash, strongest first. `poisoned: true` means a content file existed but failed verification.

### `registry.ts`
```ts
export function defaultRegistry(env?: NodeJS.ProcessEnv): string;  // npm_config_registry || https://registry.npmjs.org, no trailing slash
export function encodeName(name: string): string;                   // "@s/b" → "@s%2fb"
export function tarballUrl(registry: string, name: string, version: string): string; // {reg}/{name}/-/{base}-{version}.tgz
export function createRegistryClient(opts?: { registry?: string; fetch?: typeof fetch; maxConcurrent?: number; retries?: number; timeoutMs?: number }): RegistryClient;
```
JSON requests are memoised by URL. `publishTime(name, version)` reads `time[version]` from the full packument (`application/json`: the abbreviated one has no `time`), memoised per name, and keeps only the time map. Requests are limited to `maxConcurrent` (default 12) in flight. Bodies are streamed with caps `maxJsonBytes` 64 MiB, `maxPackumentBytes` 128 MiB and `maxTarballBytes` 512 MiB, and `Content-Length` is checked first. `tarball()` and `attestations()` refuse any URL outside the registry's origin. Redirects use `redirect: 'manual'`: at most 10 hops, http(s) only, and no internal address (`isInternalHost`: loopback, link-local, RFC 1918, CGNAT, ULA, multicast, `localhost`, or a name resolving there) unless the registry itself is internal. Every such refusal is a `RegistryRefusal` and is never retried. 5xx/429/network errors are retried with backoff (default 2 retries). 404 yields `undefined`. The User-Agent is `dependency-guard/<version>`.

### `reanimate.ts`
```ts
export class ReanimationError extends Error { readonly reason: ReanimationReason }
export interface ReanimateTarget { name: string; version: string; integrity?: string; resolved?: string }
export interface ReanimateDeps { cacheDir: string; registry: RegistryClient | null }
export async function reanimate(target: ReanimateTarget, deps: ReanimateDeps): Promise<Body>;
```
Algorithm:
1. If `resolved` is present and not `http(s)://`, fail with `NOT_REGISTRY_SOURCE`.
2. Integrity: use `target.integrity`. Otherwise, online, use `versionManifest().dist.integrity ?? shasumToSri(dist.shasum)`. A 404 fails with `NOT_FOUND`. Offline fails with `NO_INTEGRITY`.
3. Read the cache with `readFromCache`. On a hit, the source is `cache`. A poisoned entry adds a note.
4. Offline with a miss fails with `OFFLINE_CACHE_MISS`.
5. Download from `resolved` (or `dist.tarball`) when it is on the registry's origin (npmjs URLs are first rewritten to the configured registry), otherwise from `tarballUrl`, with a note. `verifySri` failing raises `INTEGRITY_MISMATCH`. A network error raises `FETCH_FAILED`.
6. `indexTarball` failing raises `CORRUPT_TARBALL`. `manifest` is parsed `package.json` or `{}`. `read(file)` calls `extractFile` on the retained tgz.

### `patches.ts`
```ts
export function loadPatches(root: string): PackagePatch[] & { forPatient(id: string): PackagePatch[] };
```
Parse each `patches/*.patch` with `diff.parsePatch`. Header path `a/<id>/<file>`: `<id>` is the longest prefix ending in `node_modules/<name>` (or `node_modules/@s/<name>`) such that `<file>` contains no further `node_modules/` segment. `/dev/null` on the old side means `creates`, and on the new side means `deletes`.

## Correctness properties
Each property is implemented as a fast-check test in `cli/test/properties/` and names itself in a comment `Feature: reanimation-engine, Property N`.

- **Property 1: SRI round-trip.** *For any* byte string `b` and algorithm `a`, `verifySri(b, sriOf(b, a))` is true. **Validates: Requirements 2.1, 2.2**
- **Property 2: SRI tamper detection.** *For any* non-empty `b` and any single-bit flip `b'`, `verifySri(b', sriOf(b))` is false. **Validates: Requirement 2.2**
- **Property 3: SRI comparison symmetry.** *For any* SRI strings `x, y`, `compareSri(x, y) === compareSri(y, x)`, and `compareSri(x, x) === 'match'` whenever `x` parses to ≥1 hash. **Validates: Requirement 2.3**
- **Property 4: Tarball index faithfulness.** *For any* generated file tree (random safe paths up to 150 chars, random bytes, random top folder name), packing it with node-tar (`portable`, gzip) and indexing it yields exactly the tree's paths with `sha512Hex` of each file. **Validates: Requirements 4.1, 4.2, 4.4, 4.5**
- **Property 5: Path safety.** *For any* string `p`, `normalizeEntryPath(p)` is either `null` or a relative POSIX path with no `..` segment, no leading `/`, no empty segment. **Validates: Requirement 4.3**
- **Property 6: Extraction agrees with the index.** *For any* generated tree, `sha512Hex(extractFile(tgz, f)) === index.files.get(f).sha512` for every `f`. **Validates: Requirements 4.4, 5.4**
- **Property 7: Disk fingerprint determinism.** *For any* generated tree written to a temp dir, two `readInstalled` calls give identical maps, and changing one byte of one file changes exactly that file's fingerprint. **Validates: Requirement 5.1**
- **Property 9: Entry paths as node-tar extracts them.** *For any* string `p` without NUL, `normalizeEntryPath(p)` equals the path node-tar 7's Unpack (`strip: 1`, `stripAbsolutePath`, `..` refusal, maxDepth 1024, `path.resolve`) writes on POSIX, or null when it writes nothing. **Validates: Requirements 4.2, 4.3**
- **Property 8: Ledger name derivation.** *For any* chain of (possibly scoped) package names, `nameFromPath(chain.map(n => 'node_modules/' + n).join('/'))` equals the last name. **Validates: Requirement 1.3**

## Error handling
- `LedgerError` → CLI exit 2 with a hint.
- `ReanimationError` never escapes a scan: the patient gets `reanimationError` and the crew decides (usually UNKNOWN).
- `TarballError` is wrapped as `CORRUPT_TARBALL`.

## Testing strategy
Unit tests use real tarballs built in-test with node-tar (a dev dependency only). Property tests cover the properties above. Integration tests that touch the network are skipped when `DEPGUARD_OFFLINE_TESTS=1`.

## Implementation notes (deviations found while building)
- **Global pax `g` headers:** their `size` is honoured but their `path` is ignored, matching node-tar (npm's extractor). Honouring it would give every later entry the same path.
- **npm extract semantics:** `indexTarball`/`extractFile` take `{ npmExtract: true }` from `reanimate()`. pacote renames a tarball's `.gitignore` to `.npmignore` (and drops it if a `.npmignore` came first). The true body uses the paths npm actually installs. This was confirmed with a real `npm install`.
- **Registry identity:** `versionManifest()` returns `undefined` when the registry answers for a different name/version (the endpoint also resolves dist-tags).
- **Registry-integrity fallback:** when the ledger has no integrity and the registry's own tarball fails the registry's integrity, the reason is `FETCH_FAILED`, not `INTEGRITY_MISMATCH`. The ledger vouched for nothing, so nothing was forged.
- **`resolved` on registry.npmjs.org** is rewritten to the configured registry, as npm does by default (`replace-registry-host=npmjs`).
- **Nested folders named `node_modules`** deeper than the package root (e.g. `docs/node_modules`) are package content and are fingerprinted. Only the package's own top-level `node_modules/` is excluded.
- **Bundled dependencies** (`inBundle`, no integrity) have no standalone body. `bundledBody()` carves their subtree out of the parent's true body, because the standalone registry tarball differs (e.g. sprintf-js inside npm@10 ships extra files).
- **Security hardening (DG-SEC-07, 08, 09, 11, 13):**
  - The tarball is inflated once. The old reader inflated again whenever the inflated bytes began with `1f 8b`, so a 3.6 KB gzip(gzip(tar)) reached 4.2 GB RSS. It now fails as `CORRUPT_TARBALL` at 53 MB.
  - Inflation is capped as described under `tarball.ts`. The worst case is about one copy of the cap (a crafted multi-member 900 MiB stream peaks at 985 MB RSS).
  - Absolute and drive-letter entries now follow node-tar. `/x.js` installs as `x.js`, and `package/C:drive.js` as `drive.js`. The old reader skipped them, which gave a false MONSTER. A differential test runs against the real `tar.x` Unpack.
  - Registry bodies are capped as described under `registry.ts`. A 2.5 GB tarball stream peaks at 595 MB, and a 1.5 GB manifest at 148 MB.
  - Lockfile `resolved` and manifest `dist.tarball`/attestation URLs no longer pick the host.
  - `stripTrailingSlashes` is a loop. The regex `/\/+$/` was quadratic.
  - Cache content files over 512 MiB are never read.
  - Limits that remain:
    - A redirect target's DNS answer is checked before the fetch, so a rebinding resolver could still answer differently.
    - The synchronous `gunzipTarball` fallback (library use only) may briefly hold twice the output for non-standard gzip.
- **Verified at scale:** every one of 1,076 cached tarballs (44,595 files) indexes identically to node-tar. 143/143 installed packages in `cli/node_modules` match their true bodies.
