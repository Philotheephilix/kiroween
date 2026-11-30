import type { ExaminerId, Severity } from './types.js';

/**
 * The finding catalogue as data: every stable finding code, which organ emits
 * it, how severe it is, what it means and what to do about it. Mirrors the
 * normative table in .kiro/specs/autopsy-crew/design.md. Shared by the crew
 * (severity defaults), the MCP server (explain_finding) and docs.
 */
export interface CatalogueEntry {
  /** The organ that emits the code; `any` for codes every organ may emit. */
  organ: ExaminerId | 'any';
  /** Default severity. A few codes are downgraded in documented cases (see `remedy`). */
  severity: Severity;
  meaning: string;
  remedy: string;
}

const REINSTALL = 'Delete node_modules and reinstall with `npm ci`, then find out how the change got onto this machine.';

const ENTRIES = {
  FILE_MODIFIED: {
    organ: 'byte-diff',
    severity: 'critical',
    meaning: 'Installed bytes differ from the true body (the published tarball).',
    remedy: `Read the diff excerpt. If you did not make this edit, treat the machine as compromised. ${REINSTALL} Use patch-package for deliberate edits.`,
  },
  FILE_ADDED: {
    organ: 'byte-diff',
    severity: 'critical',
    meaning:
      'A file Node could load as code was stitched in: a script, a native binary, an extension-less file, a package.json at any depth, a FIFO/socket/device, or any file Node would resolve in place of published code (e.g. full.js beside the published full/). A published install script excuses only files in folders the true body lacks, and in published folders only inert or build-tool files, verified native copies, or native executables (by content) beside no published native binary. Also a build/Release addon node-gyp-build would load before a published prebuild for this machine.',
    remedy: `Inspect the added file before anything runs it (the detail says how Node would reach it). ${REINSTALL}`,
  },
  FILE_ADDED_DATA: {
    organ: 'byte-diff',
    severity: 'warn',
    meaning:
      'An inert file appeared in a package that has no install script (aggregated): documentation, images, fonts, styles, type declarations, source maps, plain data that shadows no module, or a Python bytecode cache beside a published .py. Every other kind is FILE_ADDED.',
    remedy: 'Usually caches or tool output written into node_modules. Check the listed paths; `npm ci` removes them. A planted __pycache__ file would run with the next node-gyp build: delete it if unsure.',
  },
  FILE_GROWN: {
    organ: 'byte-diff',
    severity: 'info',
    meaning:
      'Files added by a published install script (aggregated): anything in a folder the true body lacks (build/, prebuilds/<platform>/); in a published folder, an inert or build-tool file (.gypi, .sh, .py), a copy of one of the package\'s own published native binaries, or a native executable (by content: ELF, Mach-O, PE, wasm) beside no published native binary (Prisma engines). Never a package.json, JavaScript or an extension-less script beside published files, or a file that shadows published code.',
    remedy: 'Expected for packages that build or download on install. Review the install script if the package is unfamiliar.',
  },
  FILE_MISSING: {
    organ: 'byte-diff',
    severity: 'warn',
    meaning: 'Published files are absent from disk (aggregated).',
    remedy: 'Often a cleanup tool (node-prune, modclean). If not, reinstall with `npm ci`.',
  },
  FILE_REPLACED_BY_SYMLINK: {
    organ: 'byte-diff',
    severity: 'critical',
    meaning: 'A published file (or directory of published files) is now a symbolic link, so code is loaded from elsewhere.',
    remedy: `Check where the link points (\`ls -l\`). ${REINSTALL}`,
  },
  FILE_REPLACED_BY_SPECIAL: {
    organ: 'byte-diff',
    severity: 'critical',
    meaning: 'A published file (or directory of published files) is now a FIFO, socket or device. Node reads whatever another process writes into a FIFO; Dependency Guard never opens it.',
    remedy: `Find the process feeding it (\`ls -l\`, \`lsof\`) and stop it. ${REINSTALL}`,
  },
  PATCHED: {
    organ: 'byte-diff',
    severity: 'warn',
    meaning: 'The difference is exactly what a patch-package patch in patches/ produces.',
    remedy: 'Expected if your team maintains this patch. Review patches/ like any other code.',
  },
  TRANSPLANT: {
    organ: 'byte-diff',
    severity: 'warn',
    meaning:
      "A published bin target or native binary was replaced (or a native binary added) by a byte-identical native binary from the verified published body of a dependency the package's own published manifest declares, at the version the ledger records or the manifest pins, by a package with a published install script (esbuild hard-links or downloads its platform binary this way). Never JavaScript or a package.json; never a stray or the donor's disk copy.",
    remedy: 'Expected for esbuild-style installers. Nothing to do unless the donor package is unexpected.',
  },
  NPM_BIN_SHEBANG_FIXED: {
    organ: 'byte-diff',
    severity: 'info',
    meaning: "npm's bin-links rewrote a CRLF hashbang line to LF in a published bin target.",
    remedy: 'Nothing to do: npm does this on every install.',
  },
  LEDGER_BODY_MISMATCH: {
    organ: 'byte-diff',
    severity: 'critical',
    meaning: 'The tarball served for this package does not match the integrity recorded in the lockfile.',
    remedy: 'Do not install or run it. Check the `resolved` URL, your registry configuration and the lockfile history (git log -p package-lock.json).',
  },
  NO_BODY: {
    organ: 'byte-diff',
    severity: 'info',
    meaning: 'The true body could not be reanimated (reason given), so the files could not be compared. The organ abstains and the patient is UNKNOWN.',
    remedy: 'Run online, or warm the npm cache with `npm ci`, and retry. Git, file and link dependencies have no published body.',
  },
  CACHE_POISONED: {
    organ: 'byte-diff',
    severity: 'warn',
    meaning: 'An npm cache entry failed integrity verification and was ignored.',
    remedy: 'Run `npm cache verify`. If entries keep failing, something is writing into ~/.npm.',
  },
  INSTALL_SCRIPT_ADDED: {
    organ: 'script-sniffer',
    severity: 'critical',
    meaning: 'The installed package.json declares a lifecycle install script that the true body does not. (warn for prepare scripts, which npm does not run for registry dependencies.)',
    remedy: `Do not run npm install/rebuild in this project until it is clean. ${REINSTALL}`,
  },
  INSTALL_SCRIPT_CHANGED: {
    organ: 'script-sniffer',
    severity: 'critical',
    meaning: 'A lifecycle install script differs from the one in the true body. (warn for prepare scripts.)',
    remedy: `Compare the quoted script with the published one. ${REINSTALL}`,
  },
  INSTALL_SCRIPT_REMOVED: {
    organ: 'script-sniffer',
    severity: 'warn',
    meaning: 'A published install script was removed from the installed package.json.',
    remedy: 'The package may be broken (e.g. a native build will not run). Reinstall with `npm ci`.',
  },
  IMPLICIT_INSTALL_SCRIPT: {
    organ: 'script-sniffer',
    severity: 'critical',
    meaning: 'A .gyp file was stitched into the package root, so npm would run `node-gyp rebuild` on install.',
    remedy: `Inspect the .gyp file: gyp actions can run arbitrary commands. ${REINSTALL}`,
  },
  INSTALL_SCRIPT_PUBLISHED: {
    organ: 'script-sniffer',
    severity: 'info',
    meaning: 'The true body itself declares install scripts (as published by the maintainer).',
    remedy: 'Not tampering. Consider `npm ci --ignore-scripts` for packages you do not need to build.',
  },
  SUSPICIOUS_CAPABILITY: {
    organ: 'script-sniffer',
    severity: 'warn',
    meaning: 'Altered or added code reaches for secrets, credentials, processes, the network, dynamic evaluation, hidden payloads or disk writes.',
    remedy: 'Read the quoted lines first: they show what the altered code would do when it runs.',
  },
  MANIFEST_UNREADABLE: {
    organ: 'script-sniffer',
    severity: 'warn',
    meaning: 'The installed package.json is missing or is not valid JSON, so its scripts cannot be compared.',
    remedy: 'Reinstall with `npm ci`.',
  },
  SIGNATURE_VERIFIED: {
    organ: 'provenance',
    severity: 'info',
    meaning: "The registry's ECDSA signature over name@version:integrity is valid.",
    remedy: 'Nothing to do.',
  },
  SIGNATURE_INVALID: {
    organ: 'provenance',
    severity: 'critical',
    meaning: 'The registry signature does not verify against the published registry key.',
    remedy: 'Do not trust this version. Check your registry configuration (a proxy may be rewriting metadata) and report it to npm security.',
  },
  SIGNATURE_UNKNOWN_KEY: {
    organ: 'provenance',
    severity: 'warn',
    meaning: 'The signature names a key id that is not among the registry keys (or the key cannot be used).',
    remedy: 'Run `npm audit signatures`. Private registries and mirrors may sign with their own keys.',
  },
  SIGNATURE_KEY_EXPIRED: {
    organ: 'provenance',
    severity: 'warn',
    meaning: 'The registry signature verifies, but with a key that has an expiry date and either had expired when this version was published, or the registry does not say when the version was published. `npm audit signatures` accepts a key only for versions published before it expired.',
    remedy: 'Run `npm audit signatures`. If the version was published after the key expired, do not trust the signature: check your registry configuration (a proxy may be rewriting metadata).',
  },
  UNSIGNED: {
    organ: 'provenance',
    severity: 'info',
    meaning: 'The registry serves no signatures for this version.',
    remedy: 'Common for private registries. Nothing to verify cryptographically.',
  },
  LEDGER_FORGED: {
    organ: 'provenance',
    severity: 'critical',
    meaning: "The lockfile integrity contradicts the registry's integrity for the same name@version.",
    remedy: 'Someone edited the lockfile or points it at a different tarball. Review `git log -p package-lock.json` and regenerate it from the registry.',
  },
  VERSION_UNPUBLISHED: {
    organ: 'provenance',
    severity: 'warn',
    meaning: 'The registry has no record of this version (HTTP 404). npm removes malware versions this way.',
    remedy: 'Check the package on npmjs.com and the GitHub advisory database; upgrade or remove it.',
  },
  PROVENANCE_VERIFIED: {
    organ: 'provenance',
    severity: 'info',
    meaning: 'An SLSA provenance attestation is bound to this exact tarball and its DSSE signature is valid for the leaf certificate. The Fulcio chain and Rekor inclusion are not checked.',
    remedy: 'Nothing to do. Run `npm audit signatures` for full Sigstore verification.',
  },
  PROVENANCE_MISMATCH: {
    organ: 'provenance',
    severity: 'critical',
    meaning: "The provenance attestation's subject sha512 is not the tarball's sha512.",
    remedy: 'The attested build did not produce this tarball. Do not trust this version; report it to the maintainers and npm.',
  },
  PROVENANCE_SIGNATURE_INVALID: {
    organ: 'provenance',
    severity: 'critical',
    meaning: 'The DSSE signature of the provenance attestation is invalid for its leaf certificate.',
    remedy: 'The attestation was altered. Do not trust this version; run `npm audit signatures`.',
  },
  ATTESTATION_UNAVAILABLE: {
    organ: 'provenance',
    severity: 'warn',
    meaning: 'The registry advertises an attestation that could not be read or used.',
    remedy: 'Retry later; run `npm audit signatures` to check it independently.',
  },
  REGISTRY_UNREACHABLE: {
    organ: 'provenance',
    severity: 'warn',
    meaning: 'The registry could not be reached, so nothing was verified. The organ abstains.',
    remedy: 'Check network and proxy settings, or run with --offline.',
  },
  STRAY_PACKAGE: {
    organ: 'graph-drift',
    severity: 'warn',
    meaning: 'A package is on disk but not in the lockfile.',
    remedy: 'Something installed it outside npm. Remove it or reinstall with `npm ci`.',
  },
  PACKAGE_DIR_SYMLINK: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'A package folder in node_modules is a symbolic link the lockfile does not record (and not a link npm\'s linked install strategy made into node_modules/.store), or a scope folder, a package\'s own node_modules folder or a .bin folder is a symbolic link. Node loads whatever it points to; Dependency Guard never follows links, so those bytes are unverified.',
    remedy: `If you ran \`npm link\` on purpose, unlink it before scanning. Otherwise: ${REINSTALL}`,
  },
  LINK_RETARGETED: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'A link the lockfile records (a workspace, a file: directory, a linked-strategy store link) points somewhere other than recorded, or a real folder sits where the lockfile records a link.',
    remedy: `Check where the link points (\`ls -l\`). If you did not re-link it yourself: ${REINSTALL}`,
  },
  LINK_FORGED: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'The lockfile marks a package as a link (link: true) yet records a registry tarball URL or an integrity for it, and a real folder sits there. npm writes link entries with a relative folder and nothing else; the flag would hide a registry package from verification. It is examined as an ordinary registry package instead.',
    remedy: `Treat the lockfile change as hostile: restore package-lock.json from a trusted commit and review who changed it. ${REINSTALL}`,
  },
  LOOSE_FILE: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'A regular file, FIFO, socket or device sits directly in a node_modules or scope folder (or where the lockfile records a package folder). Node tries x, x.js, x.json and x.node there before the package folder x/, so it hijacks require(\'x\').',
    remedy: `npm never writes such files. Inspect it before anything runs, then delete it. ${REINSTALL}`,
  },
  UNLISTED_DIRECTORY: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'A folder without package.json, not recorded in the lockfile, holds files in a node_modules folder. Node still loads its index.js for require() of that name, shadowing any verified copy further up.',
    remedy: `npm installs every package with its package.json. Inspect the folder, then delete it. ${REINSTALL}`,
  },
  BIN_LINK_HIJACKED: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'A node_modules/.bin entry is not a link to the file an installed package declares as that bin (a regular file, or a link elsewhere). npm run, npx and package scripts run it by name. POSIX only: on Windows npm writes cmd-shims, which are not checked.',
    remedy: `Check where it points (\`ls -l node_modules/.bin\`). ${REINSTALL}`,
  },
  SHADOW_MODULE: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'A node_modules folder inside a package\'s own files (e.g. src/node_modules) holds entries the true body does not. Node searches it first for require() calls made from that folder\'s parent, before every verified package. Exception: a node_modules folder under a folder the true body lacks, holding only regular build-tool files a published install script grew (node-gyp\'s build/node_modules/<target>/*.mk, Makefile, .gypi, .o, .a, .d), is left to byte-diff (FILE_GROWN): only grown code resolves through it and nothing there is a module. A package.json, an index.*, JavaScript, JSON, a link or anything else keeps it a shadow.',
    remedy: `Inspect the listed entries, then delete them. ${REINSTALL}`,
  },
  IDENTITY_SWAP: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'The installed package.json names a different package than the lockfile records at this path.',
    remedy: `A different package sits where the ledger expects another. ${REINSTALL}`,
  },
  VERSION_DRIFT: {
    organ: 'graph-drift',
    severity: 'warn',
    meaning: 'The installed version differs from the lockfile version. The body is checked against the version it claims; when the registry answers that the claimed version does not exist, against the body the lockfile pins, so a tamper hidden behind a version bump still shows as FILE_MODIFIED. Offline, an uncached claimed version leaves the body UNKNOWN.',
    remedy: 'Run `npm ci` to install exactly what the lockfile records.',
  },
  INTEGRITY_AMBIGUOUS: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'The lockfile pins a package to several different hashes of one algorithm. npm accepts a tarball matching any of them, so a decoy hash lets a tampered tarball install.',
    remedy: `Treat the lockfile change as hostile: restore package-lock.json from a trusted commit and review who changed it. ${REINSTALL}`,
  },
  NO_INTEGRITY_RECORDED: {
    organ: 'graph-drift',
    severity: 'warn',
    meaning: 'The lockfile entry has no integrity, so the download was never pinned.',
    remedy: 'Regenerate the lockfile (`rm package-lock.json && npm install`) so every entry records an integrity.',
  },
  NON_REGISTRY_SOURCE: {
    organ: 'graph-drift',
    severity: 'info',
    meaning: 'A git, file or link dependency: there is no published body to compare with.',
    remedy: 'Pin git dependencies to a commit and review local sources yourself.',
  },
  INSECURE_RESOLVED: {
    organ: 'graph-drift',
    severity: 'warn',
    meaning: 'The lockfile resolves this package over plain http.',
    remedy: 'Use an https registry URL and regenerate the lockfile.',
  },
  BUNDLE_FORGED: {
    organ: 'graph-drift',
    severity: 'critical',
    meaning: 'The lockfile marks a package inBundle without an integrity, but no package above it bundles it (or the bundler\'s verified tarball does not contain it). npm only writes inBundle for packages shipped inside a parent\'s tarball; the flag hides the package from verification. It is examined as an ordinary registry package instead.',
    remedy: `Treat the lockfile change as hostile: restore package-lock.json from a trusted commit and review who changed it. ${REINSTALL}`,
  },
  SEAL_INTACT: {
    organ: 'seal',
    severity: 'info',
    meaning: 'Every file, link and executable bit of the installed package matches the seal recorded after a trusted install (`depguard seal`).',
    remedy: 'Nothing to do. A seal adds evidence against a body, never for one: an UNKNOWN body stays UNKNOWN.',
  },
  SEAL_BROKEN: {
    organ: 'seal',
    severity: 'critical',
    meaning:
      'The installed package no longer matches the seal: a file was changed, added or removed, or a link was retargeted, since the trusted install the seal recorded. Catches tampering even where no published body exists (git dependencies, private registries, an offline cache miss).',
    remedy: `Read the listed paths. If nobody reinstalled on purpose, treat the machine as compromised. ${REINSTALL} Reseal (\`depguard seal\`) only after a trusted install.`,
  },
  SEAL_MODE_CHANGED: {
    organ: 'seal',
    severity: 'warn',
    meaning: 'Only executable bits changed since the seal: the bytes are the same, but a file became (or stopped being) executable.',
    remedy: 'Usually a tool that chmods bins. Check the listed files; an executable bit on a file that was data is suspicious.',
  },
  SEAL_STALE: {
    organ: 'seal',
    severity: 'warn',
    meaning: 'The seal records another version of the package at this install path, so it cannot be compared (the dependency was upgraded or downgraded since the seal).',
    remedy: 'Expected after a dependency update. Reseal (`depguard seal`) once the new install is trusted.',
  },
  SEAL_UNSEALED: {
    organ: 'seal',
    severity: 'warn',
    meaning: 'The seal holds no package at this install path: it was installed after the seal was made.',
    remedy: 'Expected after adding a dependency. Reseal (`depguard seal`) once the new install is trusted.',
  },
  KNOWN_MALWARE: {
    organ: 'advisories',
    severity: 'critical',
    meaning:
      'The OSV database lists this exact name@version as a malicious release (a MAL-* advisory, from the OpenSSF malicious-packages feed and others). It was evil as published, so it matches its own hash: only an advisory can name it.',
    remedy:
      'Remove the package now: delete it from package.json and the lockfile, reinstall with `npm ci`, and rotate every secret the machine could reach (npm, cloud and CI tokens, SSH keys). Read the advisory for what the release did.',
  },
  ORGAN_ERROR: {
    organ: 'any',
    severity: 'warn',
    meaning: 'An examiner hit an unexpected error and abstained.',
    remedy: 'Please report it with the detail text: https://github.com/Philotheephilix/kiroween/issues',
  },
} satisfies Record<string, CatalogueEntry>;

/** Every code in the catalogue, as a type: organs can only emit these. */
export type FindingCode = keyof typeof ENTRIES;

export const CATALOGUE: Record<string, CatalogueEntry> = ENTRIES;

/** All codes, sorted. */
export const FINDING_CODES: readonly FindingCode[] = (Object.keys(ENTRIES) as FindingCode[]).sort();

/** Default severity of a code. */
export function severityOf(code: FindingCode): Severity {
  return ENTRIES[code].severity;
}
