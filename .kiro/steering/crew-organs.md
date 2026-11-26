---
inclusion: fileMatch
fileMatchPattern: ["cli/src/crew/**", "cli/test/crew/**", "cli/test/properties/crew*", "cli/src/verdict.ts"]
---

# Writing or changing an autopsy organ

- An organ is an `Examiner` (`cli/src/types.ts`): `{ organ, title, examine(ctx) }`. It must not throw. Unexpected errors become a `warn` finding with code `ORGAN_ERROR` and vote `abstain`.
- Vote with `voteFrom(findings, examined)` from `verdict.ts`. Never hand-roll the vote.
- Severity discipline:
  - `critical` only when the evidence alone proves post-publication tampering or a forged ledger. One critical finding makes a MONSTER, so false positives are product bugs.
  - `warn` for scars that are suspicious but explainable (missing files, stale installs, explained transplants/patches, suspicious capabilities in altered code).
  - `info` for context (published install scripts, files grown by a published install script, provenance source repo).
- Use codes from the catalogue in `.kiro/specs/autopsy-crew/design.md`, mirrored in `cli/src/catalogue.ts` (`test/crew/catalogue.test.ts` fails if they disagree). A new code needs an entry in both first.
- `summary` is ≤ 60 characters, present tense, no trailing period.
- Organs read; they never write. They may call `ctx.registry` (null offline) and `ctx.bodyOf()`.
- Census anomalies (`patient.anomaly`, from `disk.ts surveyNodeModules` → `census.ts planCensus`) are graph-drift's alone: `LOOSE_FILE`, `UNLISTED_DIRECTORY`, `BIN_LINK_HIJACKED`, `LINK_RETARGETED`, `PACKAGE_DIR_SYMLINK`. An anomaly patient has no true body (version `''`); other organs abstain on it.
- Ledger forgeries graph-drift owns: `BUNDLE_FORGED` (an `inBundle` flag no bundler vouches for), `LINK_FORGED` (a `link: true` entry that records a registry tarball or an integrity, over a real folder), `INTEGRITY_AMBIGUOUS` (a decoy hash). A package behind a forged `inBundle` or `link` flag is examined as an ordinary registry package instead. Links and special files under a package's own `node_modules` folders are `SHADOW_MODULE`.
- byte-diff judges added files by how Node would resolve them (`shared.ts resolutionShadow`), never by name alone: a `package.json` at any depth, extension-less and special files (`FILE_REPLACED_BY_SPECIAL` when a published path became one) are code.
- The critical codes, by organ (each one alone makes a MONSTER; `catalogue.ts` is the authority):
  - byte-diff: `FILE_MODIFIED`, `FILE_ADDED`, `FILE_REPLACED_BY_SYMLINK`, `FILE_REPLACED_BY_SPECIAL`, `LEDGER_BODY_MISMATCH`
  - script-sniffer: `INSTALL_SCRIPT_ADDED`, `INSTALL_SCRIPT_CHANGED` (both warn for `prepare` scripts), `IMPLICIT_INSTALL_SCRIPT`
  - provenance: `SIGNATURE_INVALID`, `LEDGER_FORGED`, `PROVENANCE_MISMATCH`, `PROVENANCE_SIGNATURE_INVALID`
  - graph-drift: `IDENTITY_SWAP`, the five census anomalies, `SHADOW_MODULE` and the three ledger forgeries above
