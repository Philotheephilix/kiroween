# Requirements: Reanimation Engine

## Introduction
The reanimation engine reconstructs each installed package's **true body**, meaning its exact published contents, from dead sources: the lockfile (ledger), the npm cache, and the registry. It also reads what is actually on disk. It never decides guilt. That is the autopsy crew's job. It must be exact, path-safe, deterministic, and usable offline.

## Requirement 1: Read the ledger
**User story:** As a developer, I want my lockfile parsed exactly as npm records it, so that every installed package is checked against the version and integrity npm promised.

1. WHEN a project directory contains `npm-shrinkwrap.json`, THE engine SHALL read it in preference to `package-lock.json`.
2. WHEN the lockfile has `lockfileVersion` 2 or 3, THE engine SHALL produce one `LedgerEntry` per key of `packages` except the root key `""`.
3. THE engine SHALL derive each entry's name from the entry's `name` field when present (npm aliases), otherwise from the last `node_modules/` segment of its key (supporting `@scope/name`).
4. IF the lockfile is missing, unparseable, or `lockfileVersion` is 1, THEN THE engine SHALL fail with a `LedgerError` whose message tells the user how to fix it.
5. THE engine SHALL preserve `integrity`, `resolved`, `dev`, `optional`, `devOptional`, `peer`, `inBundle`, `link` and `hasInstallScript` exactly.

## Requirement 2: Verify integrity strings (SRI)
**User story:** As a security tool, I need npm-compatible Subresource Integrity checks, so that "verified" means what npm means.

1. THE engine SHALL parse SRI strings containing one or more whitespace-separated `algo-base64[?opts]` tokens for sha512, sha384, sha256 and sha1, ignoring unknown or malformed tokens.
2. WHEN verifying data against an SRI string, THE engine SHALL use the strongest algorithm present and accept the data iff it matches any digest of that algorithm.
3. WHEN comparing two SRI strings, THE engine SHALL compare on the strongest algorithm they share and report "no common algorithm" distinctly from "mismatch".

## Requirement 3: Reanimate the true body
**User story:** As a developer, I want the canonical package contents reconstructed without trusting anything on my disk except content-addressed, hash-verified sources.

1. WHEN an integrity is known, THE engine SHALL first look up the npm cache content store (`_cacache/content-v2/<algo>/<hex[0..2]>/<hex[2..4]>/<hex[4..]>`) and accept the bytes only if they verify.
2. IF a cache entry exists but fails verification, THEN THE engine SHALL record a note (possible cache poisoning), ignore it, and fall back to the registry.
3. WHEN online and the cache misses, THE engine SHALL download the tarball from the ledger's `resolved` https URL (or the registry's canonical tarball URL) and verify it against the ledger integrity.
4. IF the downloaded tarball does not verify, THEN THE engine SHALL fail with reason `INTEGRITY_MISMATCH` and SHALL NOT produce a body.
5. IF no integrity is recorded, THEN WHEN online THE engine SHALL use the registry's `dist.integrity` (or `dist.shasum` as sha1) for that exact name@version; offline it SHALL fail with `NO_INTEGRITY`.
6. IF the source is not a registry tarball (git, file, link), THEN THE engine SHALL fail with `NOT_REGISTRY_SOURCE`.
7. WHILE `--offline`, THE engine SHALL make zero network requests.
8. THE engine SHALL never write to the npm cache, `node_modules`, or the lockfile.

## Requirement 4: Read tarballs safely
**User story:** As a security tool, I must parse untrusted archives without being tricked.

1. THE engine SHALL support ustar headers (including the 155-byte prefix), pax extended headers (`path`, `size`), and GNU long names (`L`).
2. THE engine SHALL strip the first path component, as npm does, whatever its name (`package/`, `node/`, …).
3. IF an entry path is absolute, contains `..` after normalisation, or is empty after stripping, THEN THE engine SHALL skip it and record it.
4. THE engine SHALL include only regular files; directories, symlinks and hardlinks SHALL be skipped. When a path repeats, the last entry wins.
5. THE engine SHALL accept both gzip-compressed and uncompressed tar input.

## Requirement 5: Read the installed body
**User story:** As a developer, I want the exact bytes on disk fingerprinted, without following anything an attacker could plant.

1. THE engine SHALL fingerprint (sha512 + size) every regular file under a package directory, excluding nested `node_modules/` directories.
2. THE engine SHALL record symlinks inside a package directory without following them.
3. THE engine SHALL list installed packages under `node_modules/` recursively (scoped and nested), skipping dot-entries and symlinked package directories (workspace links).
4. THE engine SHALL expose canonical and installed bytes per file on demand for diffing.

## Requirement 6: Understand patch-package
**User story:** As a developer who patches dependencies with patch-package, I want deliberate patches recognised so they are not mistaken for tampering.

1. WHEN `<root>/patches/*.patch` files exist, THE engine SHALL parse them and map each file diff to the installed package path named in its `a/node_modules/...` header.
2. THE engine SHALL attribute a patched file to the innermost package (the last `node_modules/<name>` segment).
