# Requirements: Landing site and downloads

## Introduction
`web/` is the public face and the "working app URL": a fast, static Next.js site that explains the problem in one screen, shows a **real** recorded autopsy, and hands people every way to get Dependency Guard (npm, direct tarball download with its integrity, GitHub Action, MCP for Kiro and other clients, Kiro power).

## Requirement 1: Explain in one screen
1. THE hero SHALL state the problem ("Your lockfile verifies the download. Nothing verifies what's on your disk now."), the product in one line, a copyable install-and-scan command (`npm i -g dependency-guard@<version> && depguard scan`, never `npx` inside the project being scanned, per cli-and-ci Requirement 1.11), a primary action that plays the recorded tamper demo, and the `.tgz` download as a secondary action.
2. THE hero SHALL include a terminal that replays a real recorded run: clean install → ALIVE, tamper, rescan → MONSTER.
3. THE replay's first frame SHALL already show the clean scan (ALIVE), and the replay SHALL reach the MONSTER verdict in about 10 seconds or less. Only presentation and pacing may change; the recorded lines are shown as recorded.
4. WHEN the replay ends, THE organ lights SHALL show the patient that decided the scan verdict (the MONSTER), never a clean patient beside a MONSTER verdict.

## Requirement 2: Show the Frankenstein architecture
1. THE site SHALL show the dead sources (ledger integrity, npm cache / registry tarball, registry signature + SLSA provenance) being stitched into a true body.
2. THE site SHALL present the four organs of the autopsy crew, the question each asks, and an example finding code each can raise.
3. THE site SHALL state the vote rule (one condemning organ ⇒ MONSTER; unreanimatable ⇒ UNKNOWN).

## Requirement 3: Downloads and integrations
1. THE downloads section SHALL offer: `npm i -g dependency-guard@<version>` then `depguard scan`, `npx --yes dependency-guard@<version> scan <absolute path>` run from outside the project, and a direct `.tgz` download built from `cli/` at site build time, showing its version, size and sha512 SRI, plus a one-liner to install it.
2. THE site SHALL show copy-paste snippets for the GitHub Action, the Kiro MCP config for the reader's project (`.kiro/settings/mcp.json` running the globally installed `depguard mcp`, never `npx` in the workspace, labelled as distinct from this repository's development config), other MCP clients, and the Kiro power.
3. Every code snippet SHALL have a copy button, and SHALL keep each command on its lines (scrolling inside the snippet, never breaking a token).

## Requirement 4: Honesty
1. THE site SHALL list what Dependency Guard does not catch, as README.md's honest limits state them (malicious-as-published packages, the postinstall and CI install-script caveat, npm-only, unverified dot entries and Windows shims, file modes, packages resolved from outside the project, offline misses), and SHALL describe severities as the CLI applies them (for example `FILE_GROWN` is info, shown only with `--verbose`).

## Requirement 5: Quality
1. THE site SHALL build with `output: 'export'` and support a `PAGES_BASE_PATH` for GitHub Pages.
2. THE layout SHALL work at 360 px width without horizontal scroll, respect `prefers-reduced-motion`, and meet WCAG AA contrast, with no text smaller than 12 px.
3. THE site SHALL use no client-side analytics, trackers, or third-party requests at runtime.
4. THE navigation labels SHALL match the section headings they lead to, and on narrow screens the reader SHALL have a way back to the navigation (a back-to-top link).
