# Requirements: Autopsy Crew

## Introduction
The autopsy crew is four independent examiners ("organs"). Each answers one question about one patient (an installed package) and returns an `OrganReport` with a vote. The verdict is a pure function of the votes. The crew is the reason the product is more than `npm audit`: each organ catches a different way a body can be stitched together.

## Requirement 1: Byte-diff organ
**User story:** As a developer, I want every installed file compared with the true body, so that a single appended line is caught.

1. WHEN an installed file's sha512 differs from the true body's, THE byte-diff organ SHALL report `FILE_MODIFIED` (critical) naming the file, with a line-diff excerpt for text files.
2. WHEN a file exists on disk but not in the true body, AND the published package declares no install script, AND the file is not one of the inert kinds (documentation, images, fonts, styles, type declarations, source maps, plain data, dotfiles, Python bytecode caches of published `.py` files) or starts with a hashbang or executable header, THE organ SHALL report `FILE_ADDED` (critical); inert files SHALL be `FILE_ADDED_DATA` (warn). Extension-less files and unknown kinds are code.
3. WHEN the published package declares an install script (`preinstall`/`install`/`postinstall`, or an implicit `binding.gyp` build), THE organ SHALL report as `FILE_GROWN` (info) the added files in folders the true body does not have; in a published folder, only inert files (as in 1.2), build-tool files Node never resolves (`.gyp`, `.gypi`, `.sh`, `.py`…), copies of one of the package's own published native binaries, and, in a folder holding no published native binary, files whose content is a native executable (ELF, Mach-O, PE, wasm; Prisma's engines); a file a declared dependency's verified body holds SHALL be `TRANSPLANT` (1.7). JavaScript, extension-less or unknown-kind files that are no native executable, and a native binary beside published native binaries that is no verified copy, added to a published folder, SHALL be `FILE_ADDED` (critical).
4. WHEN a published file is missing from disk, THE organ SHALL report `FILE_MISSING` (warn).
5. WHEN a published regular file has been replaced by a symlink, THE organ SHALL report `FILE_REPLACED_BY_SYMLINK` (critical).
6. WHEN a modified file's bytes equal the patch-package patch applied to the true body's bytes, THE organ SHALL report `PATCHED` (warn) instead of `FILE_MODIFIED`.
7. WHEN a package with a published install script has a modified bin target or native binary whose bytes equal a file of the verified published body (`ctx.publishedBody`) of a dependency its TRUE-BODY manifest declares in `optionalDependencies` or `dependencies`, at the version the ledger records for the copy Node resolves or the exact version the manifest pins, THE organ SHALL report `TRANSPLANT` (warn), as esbuild does when it hard-links or downloads its platform binary. Strays, undeclared packages, donor disk copies, JavaScript and JSON files SHALL never explain a change.
8. WHEN a modified file is a published `bin` target and the only change is npm's CRLF→LF shebang fix, THE organ SHALL report `NPM_BIN_SHEBANG_FIXED` (info).
9. IF the true body cannot be reanimated because the registry tarball contradicts the ledger, THEN THE organ SHALL report `LEDGER_BODY_MISMATCH` (critical). For other reanimation failures it SHALL abstain.
10. WHEN the npm cache held a tarball that failed verification, THE organ SHALL report `CACHE_POISONED` (warn).
11. WHEN an added file would be loaded by Node in place of, or on the way to, published code (a `package.json` at any depth; a file inside a folder that replaced a published file; a file under `<published folder>/node_modules/`; a file answering `require('./x')` beside a published `x.js`, `x.json`, `x.node` or folder `x/`; a file in a new folder `x/` whose published `x.js`, `x.json` or `x.node` is gone), THE organ SHALL report `FILE_ADDED` (critical), whatever install script the package publishes.
12. WHEN a published file, or a folder of published files, is a FIFO, socket or device on disk, THE organ SHALL report `FILE_REPLACED_BY_SPECIAL` (critical) without opening it; a FIFO, socket or device that is not in the true body SHALL be `FILE_ADDED` (critical).
13. THE organ SHALL decide every verdict from fingerprints (sha512, size) and record every critical finding before computing evidence; evidence SHALL be bounded (no line diff above 1 MiB or 20 000 lines, iterative JSON comparison at any depth) and guarded per finding, so that no file's content can make the organ throw or abstain.
14. WHEN a package whose published install script runs `node-gyp-build` publishes a prebuild that node-gyp-build would choose on the scanning machine (`prebuilds/<platform>-<arch>/`, matching runtime, napi/ABI, uv, armv and libc tags), and a `*.node` file sits in `build/Release/` or `build/Debug/` that the true body lacks, THE organ SHALL report `FILE_ADDED` (critical): node-gyp-build loads it before the prebuild, and the install script builds nothing when the prebuild loads (only a forced build from source would).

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
3. THE organ SHALL verify the registry's ECDSA P-256 signature over `name@version:integrity` using `/-/npm/v1/keys`. An invalid signature SHALL be `SIGNATURE_INVALID` (critical). A valid one SHALL be `SIGNATURE_VERIFIED` (info), unless its key carries an `expires` that is not after the version's publish time (the packument `time`, through `RegistryClient.publishTime`), or the publish time is unknown: then it SHALL be `SIGNATURE_KEY_EXPIRED` (warn) and not count as verified, as in `npm audit signatures`. A signature by an expired key never weakens `LEDGER_FORGED`.
4. WHEN an SLSA provenance attestation exists, THE organ SHALL check that its in-toto subject sha512 equals the tarball's sha512 (`PROVENANCE_MISMATCH`, critical, otherwise), verify the DSSE signature against the bundle's leaf certificate (`PROVENANCE_SIGNATURE_INVALID`, critical, otherwise), and report the source repository and commit (`PROVENANCE_VERIFIED`, info).
5. WHEN the registry has no record of the version, THE organ SHALL report `VERSION_UNPUBLISHED` (warn), since npm removes malware versions this way.

## Requirement 4: Graph-drift organ
**User story:** As a developer, I want to know if the shape of `node_modules` disagrees with the ledger.

1. WHEN a package is on disk but not in the ledger, THE organ SHALL report `STRAY_PACKAGE` (warn).
2. WHEN the installed package's name differs from the ledger's, THE organ SHALL report `IDENTITY_SWAP` (critical).
3. WHEN the installed version differs from the ledger's, THE organ SHALL report `VERSION_DRIFT` (warn) and the body SHALL be checked against the version it claims (against the integrity the ledger records for that exact name@version, if it records one); WHEN the registry answers that the claimed version does not exist and the ledger entry pins an integrity, the body SHALL be checked against the ledger-pinned body instead, so a version bump cannot hide a tamper; offline or on a network failure nothing proves the claim false, so the patient SHALL stay UNKNOWN (an honest stale install looks the same).
4. WHEN the ledger entry has no integrity, or resolves from git/file/http, THE organ SHALL report it (`NO_INTEGRITY_RECORDED` warn, `NON_REGISTRY_SOURCE` info, `INSECURE_RESOLVED` warn).
5. WHEN a package folder in any `node_modules` is a symbolic link that the ledger does not record as a link, THE organ SHALL report `PACKAGE_DIR_SYMLINK` (critical) without following the link.
6. WHEN the ledger integrity lists more than one distinct digest for one algorithm, THE organ SHALL report `INTEGRITY_AMBIGUOUS` (critical): npm accepts a tarball matching any of them.
7. WHEN a link the ledger records (`link: true`) points anywhere but its recorded `resolved` folder, or a real folder sits where the ledger records a link, or a linked-strategy link at a ledger path points at the store entry of another package, THE organ SHALL report `LINK_RETARGETED` (critical).
8. WHEN a regular file, FIFO, socket or device sits directly in any `node_modules` or scope folder (including a ledger package path that became a file), THE organ SHALL report `LOOSE_FILE` (critical), and the ledger entry SHALL NOT be reported absent.
9. WHEN a folder without `package.json` that the ledger does not record holds anything besides a nested `node_modules` in any `node_modules` folder, THE organ SHALL report `UNLISTED_DIRECTORY` (critical); a folder holding only a nested `node_modules` SHALL be descended into instead.
10. WHEN an entry of any `node_modules/.bin` folder is not a symbolic link whose lexical target is the file an installed package of that same `node_modules` folder declares as exactly that bin (`bin` string, object or array, or `directories.bin`), THE organ SHALL report `BIN_LINK_HIJACKED` (critical) on POSIX systems; a link to a package that is not installed SHALL NOT be condemned.
11. WHEN the ledger marks an entry `inBundle` without an integrity but no package above it bundles it (no bundling ancestor, or the bundler's verified tarball lacks it), THE organ SHALL report `BUNDLE_FORGED` (critical), and the package SHALL be examined as an ordinary registry package.
12. WHEN a `node_modules` folder inside a package's own files holds a link, a special file, or a file the true body does not contain, THE organ SHALL report `SHADOW_MODULE` (critical), except a folder whose parent folder the true body lacks, of a package with a published install script, holding only regular build-tool files in subfolders (node-gyp's `build/node_modules/<target>/*.mk`), which no verified code resolves through; a `package.json`, an `index.*` or any other module-like file there keeps it `SHADOW_MODULE`.
13. WHEN a scope folder, a package's own `node_modules` folder or a `.bin` folder is a symbolic link, THE organ SHALL report `PACKAGE_DIR_SYMLINK` (critical).
14. WHEN a real folder sits at a ledger entry marked `link: true` that also records an http(s) `resolved` or an integrity, THE organ SHALL report `LINK_FORGED` (critical), and the package SHALL be examined as an ordinary registry package against that entry.

## Requirement 5: The vote
1. AN organ SHALL vote `monster` if any of its findings is critical, otherwise `alive` if it examined the patient, otherwise `abstain`.
2. A patient SHALL be MONSTER if any organ votes `monster`, UNKNOWN if byte-diff abstained, otherwise ALIVE.
3. A scan SHALL be MONSTER if any patient is MONSTER. Otherwise, under `--strict`, it SHALL be UNKNOWN if any patient is UNKNOWN. Otherwise it SHALL be ALIVE.
4. Findings in a report SHALL be sorted deterministically (critical → warn → info, then file, then code).
