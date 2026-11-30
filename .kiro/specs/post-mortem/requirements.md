# Requirements: Post-mortem (SARIF, seal, advisories)

## Introduction
The crew answers one question: does `node_modules` still hold what was published? Three opt-in additions carry that answer further without changing the engine or the crew. SARIF puts the verdict where reviewers already look (GitHub code scanning). The seal records a trusted install, so a later scan can hold `node_modules` to it, including the bodies that have no published body to compare with (git, `file:` and vendored tarballs) and the file modes the crew does not compare. Advisories look every release up in the OSV database, to catch the one thing the crew cannot see: a release that was malicious as published.

Seal and advisories are *consultants*: examiners passed to `scan()` in `ScanOptions.consultants`, run after the four organs, voting like them. They never acquit: a body the crew left UNKNOWN stays UNKNOWN whatever a consultant says, and a consultant's critical finding makes a MONSTER.

## Requirement 1: SARIF output
1. WHEN `depguard scan --sarif <file>` runs, THE CLI SHALL write one SARIF 2.1.0 document to `<file>` (atomic write), whatever else it prints, and SHALL still exit with the verdict's code. The `--report` file SHALL be written after it, so that a failed write leaves no report claiming a verdict, and THE GitHub Action SHALL set `verdict=ERROR` whenever the CLI exits 2.
2. THE document SHALL declare one rule per finding code of the catalogue, plus `UNKNOWN_BODY`, with the meaning as description, the remedy as help, the level `error`, `warning` or `note` by severity, and a `security-severity` of 9.5, 5.0 or 1.0.
3. Each critical or warn finding SHALL be one result, and each UNKNOWN body one `note`; info findings SHALL NOT be results.
4. A result's primary location SHALL be the package's line in the lockfile (line 1 when it cannot be found); the file in `node_modules` that a finding names SHALL be a related location. Paths SHALL be relative to `$GITHUB_WORKSPACE` (or the working directory) with `uriBaseId` `%SRCROOT%` when inside it, symlinks resolved, and absolute `file:` URIs otherwise.
5. Results SHALL carry a stable `partialFingerprints` entry, and the run an `automationDetails.id` that names the project's path, so that two projects in one repository keep separate alerts.
6. Text quoted from disk, the ledger or the registry SHALL have control, BiDi and format characters escaped (cli-and-ci Requirement 2.10), and each message SHALL be at most 4000 characters.
7. THE GitHub Action SHALL accept `sarif: true`, write the document under `$RUNNER_TEMP` and expose its path as the output `sarif`.

## Requirement 2: The seal
1. WHEN `depguard seal [dir] [--out <file>]` runs, THE CLI SHALL scan as `depguard scan` does and, unless a body is a MONSTER, write a seal (default `depguard.seal.json` in the project) recording every examined body: its install path, name, version, a sha512 digest of its file listing, and each file's short hash, executable bit, link target or special type.
2. IF any body is a MONSTER, THEN THE CLI SHALL NOT write a seal and SHALL exit 1 saying why (and, for a known malicious release, that it must be removed rather than reinstalled). Under `--strict`, an UNKNOWN body SHALL also refuse the seal (exit 3). Otherwise UNKNOWN bodies SHALL be sealed as found, and the CLI SHALL say how many.
3. THE seal SHALL carry a format tag, the time it was made, the lockfile's sha512, and a sha512 digest of its canonical JSON. THE CLI SHALL print that digest and the command that pins it (`depguard scan --against <seal> --seal-digest <digest>`).
4. THE CLI SHALL refuse (exit 2) to write a seal inside `node_modules`, and `seal` SHALL refuse `--only`, `--against` and `--sarif`.
5. WHEN `depguard scan --against <seal>` runs, THE seal consultant SHALL rule each examined body: `SEAL_INTACT` (info) when its listing digest matches; `SEAL_BROKEN` (critical) with up to 10 changed, added and removed files when its contents differ; `SEAL_MODE_CHANGED` (warn) when only executable bits differ; `SEAL_STALE` (warn) when the seal records another name or version at that path, unless the lockfile says the body has no published body at all (git, `file:`, a link, or bundled inside one of those; for a stray, a version the registry does not have) and its files differ from the seal, which is `SEAL_BROKEN`; `SEAL_UNSEALED` (warn) when the seal does not record the path.
6. IF the seal's digest does not match its contents, or `--seal-digest` names another digest, THEN THE CLI SHALL refuse with exit 2 before examining anything. `--seal-digest` SHALL require `--against` and a sha512 SRI.
7. THE seal SHALL NOT acquit: a body the crew left UNKNOWN SHALL stay UNKNOWN even when the seal matches, and SHALL become a MONSTER when the seal is broken.
8. THE report, the step summary and `ScanResult.seal` SHALL say which seal was used, when it was made, how many bodies it records, and whether the lockfile changed since.
9. THE GitHub Action SHALL accept `against` and `seal-digest`.

## Requirement 3: Advisories
1. WHEN `depguard scan --advisories` runs, THE CLI SHALL look every package of the ledger resolved from the public npm registry (name and version only; a private registry's packages SHALL NOT be sent) up in the OSV database before examining, in batches of at most 1000 queries, and SHALL say in `--help` that names and versions are sent to api.osv.dev.
2. THE advisories consultant SHALL raise `KNOWN_MALWARE` (critical) for each malware advisory (an id that starts with `MAL-`) naming the examined release, or the name@version its `package.json` claims when that differs, with the advisory's summary and its osv.dev link as evidence. Other advisories (CVEs) SHALL NOT be findings.
3. Bodies not from the public npm registry (git, `file:`, links, private registries, and packages bundled inside one) and census anomalies SHALL abstain, and the report SHALL count them. Hosts (`host[:port]`) and URL prefixes named in `DEPGUARD_ADVISORY_REGISTRIES` SHALL count as the public registry. A stray SHALL be looked up by the identity it claims, unless it sits in a private package's folder. WHEN none of the ledger's packages is looked up, THE CLI SHALL refuse the scan (exit 2), whatever strays were. WHEN no package at all can be looked up, THE CLI SHALL refuse the scan (exit 2).
4. IF OSV cannot be reached after two retries, THEN THE CLI SHALL exit 2 with one line that suggests retrying or dropping `--advisories`; it SHALL NOT pass silently.
5. `--advisories` SHALL be refused with `--offline`. `$DEPGUARD_OSV_URL` SHALL point the lookup at a mirror.
6. Requests SHALL time out after 30 seconds, refuse redirects and responses over 32 MiB (counted as the body streams in), and send no file, path or lockfile content.
7. THE report, the step summary and `ScanResult.advisories` SHALL say how many releases were looked up and how many are known malicious. THE GitHub Action SHALL accept `advisories: true`.
