# Requirements: Autopsy Crew

## Introduction
The autopsy crew is four independent examiners ("organs"). Each answers one question about one patient (an installed package) and returns an `OrganReport` with a vote. The verdict is a pure function of the votes. The crew is the reason the product is more than `npm audit`: each organ catches a different way a body can be stitched together.

## Requirement 1: Byte-diff organ
**User story:** As a developer, I want every installed file compared with the true body, so that a single appended line is caught.

1. WHEN an installed file's sha512 differs from the true body's, THE byte-diff organ SHALL report `FILE_MODIFIED` (critical) naming the file, with a line-diff excerpt for text files.
2. WHEN a file exists on disk but not in the true body, AND the published package declares no install script, AND the file is code-like, THE organ SHALL report `FILE_ADDED` (critical).
3. WHEN the published package declares an install script (`preinstall`/`install`/`postinstall`, or an implicit `binding.gyp` build), THE organ SHALL report added files as `FILE_GROWN` (info), not as tampering.
4. WHEN a published file is missing from disk, THE organ SHALL report `FILE_MISSING` (warn).
5. WHEN a published regular file has been replaced by a symlink, THE organ SHALL report `FILE_REPLACED_BY_SYMLINK` (critical).
6. WHEN a modified file's bytes equal the patch-package patch applied to the true body's bytes, THE organ SHALL report `PATCHED` (warn) instead of `FILE_MODIFIED`.
7. WHEN a package with a published install script has a modified file whose bytes equal a file of a verified dependency's true body, THE organ SHALL report `TRANSPLANT` (warn), as esbuild does when it hard-links its platform binary.
8. WHEN a modified file is a published `bin` target and the only change is npm's CRLF→LF shebang fix, THE organ SHALL report `NPM_BIN_SHEBANG_FIXED` (info).
9. IF the true body cannot be reanimated because the registry tarball contradicts the ledger, THEN THE organ SHALL report `LEDGER_BODY_MISMATCH` (critical). For other reanimation failures it SHALL abstain.
10. WHEN the npm cache held a tarball that failed verification, THE organ SHALL report `CACHE_POISONED` (warn).

## Requirement 2: Script-sniffer organ
**User story:** As a developer, I want to know if an install script was stitched into a package after publication, and what any altered code reaches for.

1. WHEN the installed `package.json` declares a `preinstall`, `install` or `postinstall` script that the true body does not, or declares it differently, THE organ SHALL report `INSTALL_SCRIPT_ADDED` / `INSTALL_SCRIPT_CHANGED` (critical), quoting the script.
2. WHEN a root `*.gyp` file exists on disk but not in the true body and no explicit install script exists, THE organ SHALL report `IMPLICIT_INSTALL_SCRIPT` (critical).
3. WHEN the true body itself declares install scripts, THE organ SHALL report `INSTALL_SCRIPT_PUBLISHED` (info).
4. WHEN code-like text that is altered or added contains lines reaching for secrets, processes, network, dynamic evaluation, hidden payloads, disk writes or credentials, THE organ SHALL report `SUSPICIOUS_CAPABILITY` (warn) quoting up to 5 lines.

## Requirement 3: Provenance organ
**User story:** As a developer, I want the registry's own cryptographic word that this integrity is what was published.

1. WHILE offline, THE organ SHALL abstain.
2. WHEN any digest the ledger integrity lists for the strongest algorithm it shares with the registry (`dist.integrity`, plus `dist.shasum` as sha1) is not one the registry published, THE organ SHALL report `LEDGER_FORGED` (critical). A decoy digest beside the real one is a forgery, because npm accepts a tarball matching any listed digest.
3. THE organ SHALL verify the registry's ECDSA P-256 signature over `name@version:integrity` using `/-/npm/v1/keys`. An invalid signature SHALL be `SIGNATURE_INVALID` (critical). A valid one SHALL be `SIGNATURE_VERIFIED` (info).
4. WHEN an SLSA provenance attestation exists, THE organ SHALL check that its in-toto subject sha512 equals the tarball's sha512 (`PROVENANCE_MISMATCH`, critical, otherwise), verify the DSSE signature against the bundle's leaf certificate (`PROVENANCE_SIGNATURE_INVALID`, critical, otherwise), and report the source repository and commit (`PROVENANCE_VERIFIED`, info).
5. WHEN the registry has no record of the version, THE organ SHALL report `VERSION_UNPUBLISHED` (warn), since npm removes malware versions this way.

## Requirement 4: Graph-drift organ
**User story:** As a developer, I want to know if the shape of `node_modules` disagrees with the ledger.

1. WHEN a package is on disk but not in the ledger, THE organ SHALL report `STRAY_PACKAGE` (warn).
2. WHEN the installed package's name differs from the ledger's, THE organ SHALL report `IDENTITY_SWAP` (critical).
3. WHEN the installed version differs from the ledger's, THE organ SHALL report `VERSION_DRIFT` (warn) and the body SHALL be checked against the version it claims.
4. WHEN the ledger entry has no integrity, or resolves from git/file/http, THE organ SHALL report it (`NO_INTEGRITY_RECORDED` warn, `NON_REGISTRY_SOURCE` info, `INSECURE_RESOLVED` warn).
5. WHEN a package folder in any `node_modules` is a symbolic link that the ledger does not record as a link, THE organ SHALL report `PACKAGE_DIR_SYMLINK` (critical) without following the link.
6. WHEN the ledger integrity lists more than one distinct digest for one algorithm, THE organ SHALL report `INTEGRITY_AMBIGUOUS` (critical): npm accepts a tarball matching any of them.

## Requirement 5: The vote
1. AN organ SHALL vote `monster` if any of its findings is critical, otherwise `alive` if it examined the patient, otherwise `abstain`.
2. A patient SHALL be MONSTER if any organ votes `monster`, UNKNOWN if byte-diff abstained, otherwise ALIVE.
3. A scan SHALL be MONSTER if any patient is MONSTER. Otherwise, under `--strict`, it SHALL be UNKNOWN if any patient is UNKNOWN. Otherwise it SHALL be ALIVE.
4. Findings in a report SHALL be sorted deterministically (critical → warn → info, then file, then code).
