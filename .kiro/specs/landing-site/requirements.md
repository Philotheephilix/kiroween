# Requirements: Landing site and downloads

## Introduction
`web/` is the public face and the "working app URL": a fast, static Next.js site that explains the problem in one screen, shows a **real** recorded autopsy, and hands people every way to get Dependency Guard (npm, direct tarball download with its integrity, GitHub Action, MCP for Kiro and other clients, Kiro power).

## Requirement 1: Explain in one screen
1. THE hero SHALL state the problem ("Your lockfile verifies the download. Nothing verifies what's on your disk now."), the product in one line, and a copyable `npx dependency-guard scan` command with a primary Download action.
2. THE hero SHALL include a terminal that replays a real recorded run: clean install → ALIVE, tamper, rescan → MONSTER.

## Requirement 2: Show the Frankenstein architecture
1. THE site SHALL show the dead sources (ledger integrity, npm cache / registry tarball, registry signature + SLSA provenance) being stitched into a true body.
2. THE site SHALL present the four organs of the autopsy crew, the question each asks, and an example finding code each can raise.
3. THE site SHALL state the vote rule (one condemning organ ⇒ MONSTER; unreanimatable ⇒ UNKNOWN).

## Requirement 3: Downloads and integrations
1. THE downloads section SHALL offer: `npm i -g dependency-guard`, `npx dependency-guard scan`, and a direct `.tgz` download built from `cli/` at site build time, showing its version, size and sha512 SRI, plus a one-liner to install it.
2. THE site SHALL show copy-paste snippets for the GitHub Action, the Kiro MCP config (`.kiro/settings/mcp.json`), other MCP clients, and the Kiro power.
3. Every code snippet SHALL have a copy button.

## Requirement 4: Honesty
1. THE site SHALL list what Dependency Guard does not catch (malicious-as-published packages, postinstall-trigger caveat, npm-only).

## Requirement 5: Quality
1. THE site SHALL build with `output: 'export'` and support a `PAGES_BASE_PATH` for GitHub Pages.
2. THE layout SHALL work at 360 px width without horizontal scroll, respect `prefers-reduced-motion`, and meet WCAG AA contrast.
3. THE site SHALL use no client-side analytics, trackers, or third-party requests at runtime.
