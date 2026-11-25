# Requirements: CLI, live autopsy view and CI gate

## Introduction
`depguard` is the surface people see. It orchestrates the engine and the crew (`scan.ts`), renders a live autopsy in a terminal, prints a stable plain report in CI, emits JSON for machines, and fails builds via exit codes and a GitHub Action.

## Requirement 1: Scan orchestration
1. WHEN `depguard scan [dir]` (or bare `depguard`) runs, THE CLI SHALL examine every ledger entry under a `node_modules/` folder (the project's or a workspace's) that is installed, excluding `link` entries, plus every stray package on disk. A ledger package folder that lost its `package.json` but still holds files, or that was swapped for a symbolic link, counts as installed (it is examined, never listed as absent).
   - Bundled dependencies (`inBundle` without an integrity of their own) ARE examined, so files stitched into a bundled copy are caught, but they SHALL NOT be reanimated on their own: their true body is the matching subtree of the nearest non-bundled ancestor's verified tarball (the crew's `trueBodyOf()` carves it out through `bodyOf()`). Their standalone registry tarballs may legitimately differ from the bundled copies (npm trims what it bundles), and fetching them would cost one download per bundled package.
2. WHEN a ledger entry is not installed, THE CLI SHALL list it under `absent` with reason optional/dev/peer/missing and SHALL NOT change the verdict.
3. WHEN the installed version differs from the ledger (same name), THE CLI SHALL reanimate the version the disk claims, so that a stale install is not mistaken for tampering.
4. THE CLI SHALL run the crew sequentially per patient and patients concurrently (default 8), emitting `ScanEvent`s.
5. THE CLI SHALL make `bodyOf()` memoised per scan and `resolveDependency()` follow Node's upward `node_modules` lookup.
6. `--only <name>` (repeatable) SHALL restrict examination to those package names.
7. WHEN `dir` has no lockfile, THE CLI SHALL walk up to the nearest ancestor holding `package-lock.json` or `npm-shrinkwrap.json` (as npm does), stopping at a directory of another package manager, and SHALL say on stderr which project it scans. A lockfile path SHALL mean its directory. A path that does not exist, or a file that is not a lockfile, SHALL be an error (exit 2) that says so; it SHALL NOT suggest creating a lockfile.
8. WHEN an `--only` name matches no installed package, THE CLI SHALL exit 2 with one line naming it and, where one exists, a hint: the closest ledger name (Levenshtein), the name without its `@version`, or "in the lockfile but not installed".
9. WHEN the ledger lists packages but none is installed, THE CLI SHALL exit 2 with `node_modules is missing or empty: run npm ci first`, whatever `--strict` says. A ledger with no packages at all is not an error.
10. WHEN `--cache <dir>` names nothing, or a file, THE CLI SHALL exit 2 with one line rather than treat it as an empty cache.

## Requirement 2: Output
1. WHILE stdout is a TTY and `--json` is not set, THE CLI SHALL show a live view: a progress bar and up to 6 patients "on the table" whose four organ lights change from pending to ✓/✗/· as each organ reports. Finished MONSTER/UNKNOWN blocks scroll above it.
2. WHEN stdout is not a TTY, THE CLI SHALL print the plain report (no cursor movement). Colour SHALL follow TTY detection, `NO_COLOR`, `FORCE_COLOR` and `--no-color`.
3. A MONSTER or UNKNOWN patient SHALL be printed as a block: verdict, name@version, install path, then one line per organ with its glyph and summary, followed by its critical and warn findings with evidence (diff lines, script text).
4. ALIVE patients SHALL be one line each when ≤ 40 bodies were examined or `--all` is set. Otherwise only scarred ALIVE patients (with warn findings) are listed, plus a count.
5. THE report SHALL end with a verdict line (`VERDICT ☠ MONSTER · n monster · n alive · n unknown · n examined in t s`) and a one-sentence next step. The overall label SHALL never be a green `✓ ALIVE` while any body is UNKNOWN: it SHALL read `? UNVERIFIED` (yellow) when the scan passes with UNKNOWN bodies, and `? UNKNOWN` when the verdict is UNKNOWN (Requirement 3.1); the next step SHALL say how to verify them.
6. `--json` SHALL print exactly one `ScanResult` JSON document and nothing else on stdout. Its `verdict` is the gate's verdict (Requirement 3.1). `--report <file>` SHALL also write that document to a file, whatever else is printed.
7. Every failure SHALL be one line on stderr with exit 2. A usage error SHALL be one line ending in `(run depguard --help)`, without the full usage. No output SHALL ever contain a stack trace (`DEPGUARD_DEBUG=1` prints one for an unexpected error). A reader that closes stdout early (EPIPE) SHALL end the run quietly with the computed exit code; any other stdout write failure SHALL be one line and exit 2.
8. In a terminal, the verdict rule and organ summaries SHALL fit the terminal width; elsewhere (pipes, JSON, markdown, MCP) organ summaries SHALL NOT be cut by the renderer. An interrupt (Ctrl-C) SHALL clear the whole live region, restore the cursor and exit 130.
9. `--verbose` SHALL show the info findings of every body the report lists; it SHALL NOT list more ALIVE bodies (that is `--all`), and `--help` SHALL say so.

## Requirement 3: Exit codes
1. THE CLI SHALL exit 0 when no body is condemned, 1 when any MONSTER, 2 on usage/ledger errors (and the refusals of Requirements 1.7–1.10), and 3 when the gate's verdict is UNKNOWN: under `--strict` when any body is UNKNOWN, and without `--strict` when not a single body could be verified (no MONSTER, no ALIVE, at least one UNKNOWN). Otherwise UNKNOWN bodies exit 0, labelled UNVERIFIED (Requirement 2.5).

## Requirement 4: CI gate
1. WHEN `GITHUB_ACTIONS=true`, THE CLI SHALL emit `::error file=…,title=…::…` annotations for critical findings, with `file` relative to `$GITHUB_WORKSPACE` once both paths are resolved through symlinks, and one `::error title=Dependency Guard::…` for a failure that exits 2. It SHALL append a markdown autopsy to `$GITHUB_STEP_SUMMARY`: the overall label of Requirement 2.5, the project path relative to the workspace, the counts, the next step and the tool version; every MONSTER in full; and the UNKNOWN bodies as one table (name, install path, reason), at most 25 rows, then `+N more`.
2. THE repository SHALL provide a composite GitHub Action (`action.yml`) with inputs `path`, `offline`, `strict` and `args`. It builds the CLI from the action's own source and fails the job on a MONSTER. It SHALL declare and write the outputs `verdict` (ALIVE, UNVERIFIED, UNKNOWN, MONSTER or ERROR), `monster`, `alive`, `unknown`, and `report`: the path of the JSON report it writes under `$RUNNER_TEMP`.
3. THE repository CI SHALL prove the tamper demo end to end: a clean install is ALIVE (exit 0), and after appending a line to `node_modules/is-odd/index.js` it is MONSTER (exit 1).

## Requirement 5: The live demo
1. `cli/scripts/demo.sh` SHALL create a throwaway project, install `is-odd`, scan (ALIVE), tamper, and scan again (MONSTER), pausing between steps when run interactively.
