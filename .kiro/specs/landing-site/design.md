# Design: Landing site and downloads

## Visual language: "the anatomical theatre"
An 1818 laboratory notebook meets a green-phosphor terminal.
- Ink background `#0b0c0a`, parchment text `#e9e2d0`, brass rules `#b8954f`, specimen-green `#8cff6b` (ALIVE), arterial red `#ff4d4d` (MONSTER), sulfur yellow `#f2c94c` (UNKNOWN).
- Display type: *IM Fell English* (period anatomical plates). Body and terminal: *JetBrains Mono Variable*. Both self-hosted via `@fontsource` (no runtime third-party requests).
- Ornament: thin brass hairlines, numbered plate captions ("Plate I: The Dead Sources"), stitched dashed seams between sections. Motion: terminal replay and organ lights only. All of it is disabled under `prefers-reduced-motion`.

## Page structure (`web/app/page.tsx`, single page)
1. **Hero**: headline, sub-line, `npx dependency-guard scan` copy pill, buttons [Download] [GitHub], and the replay terminal.
2. **Plate I: The Dead Sources**: three source cards stitched (SVG seam) into "the true body".
3. **Plate II: The Autopsy Crew**: four organ cards (byte-diff, script-sniffer, provenance, graph-drift), each with its question and a sample finding code.
4. **Plate III: The Vote**: ALIVE / MONSTER / UNKNOWN rules and exit codes.
5. **Plate IV: Where it runs**: tabs for CLI · GitHub Action · MCP (Kiro / other clients) · Kiro power.
6. **Downloads**: npm, direct tarball (version, size, SRI, install one-liner), source.
7. **What it does not catch**: the honest limits.
8. **Footer**: MIT, GitHub, "built with Kiro" note, #KiroweenHackathon26.

## Data flow for downloads
`web/scripts/pack-cli.mjs` runs on `predev` and `prebuild`:
1. `npm ci` (if `../cli/node_modules` is missing) and `npm pack` in `../cli` with destination `web/public/downloads/`.
2. Compute the sha512 SRI and size, write `web/public/downloads/dependency-guard-latest.tgz` (copy), and write `web/app/release.json` `{ version, file, latest, integrity, size, builtAt }`.
Both outputs are git-ignored. The page imports `release.json`.

## Demo recording
`web/app/demo-run.json` is a committed recording of a **real** run, captured by `web/scripts/record-demo.mjs`, which executes `cli/scripts/demo.sh` non-interactively with `FORCE_COLOR=1`. It is an array of `{ kind: 'cmd' | 'out', text }`. The terminal component converts SGR colour codes to spans (`web/app/ansi.ts`), types commands, and streams output.

## Components (`web/app/components/`)
`Terminal.tsx` (client), `CopyButton.tsx` (client), `Tabs.tsx` (client), `OrganCard.tsx`, `Plate.tsx`. Everything else is server-rendered static HTML.
