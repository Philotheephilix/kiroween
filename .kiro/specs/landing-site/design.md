# Design: Landing site and downloads

## Visual language: forest and cream
A calm, short page. One memorable element (the dot-matrix field under the hero); everything around it is quiet.
- Palette: forest `#14281d` (900, page), `#1a3326` (800, cards), `#264735` (700, active pills and icon tiles), `#335c44`, `#447654`, `#68ac7b`, `#94cb9d` (links), `#b0e6bc` (200, highlights); cream `#ebe9dc` (headings), `#e8e6d9`, `#a7b9ab` (body, 7.5:1 on forest-900) and `#94a896` (muted text, 6.1:1; the reference's `#758879` is 4.1:1, under AA, so it is used for nothing but text-free decoration). Verdict colours: ALIVE `#b0e6bc`, MONSTER `#f4978e`, UNKNOWN `#e8c872`.
- Type: *Plus Jakarta Sans Variable* for everything set in prose (h1 72 px medium, tight tracking; h2 30 px medium; body 16–18 px); *Fira Code Variable* for commands, paths, codes and the footer, with ligatures off so `&&` and `->` show their real characters. Both self-hosted via `@fontsource-variable` (no runtime third-party requests).
- Structure: a fixed header (mark + wordmark, a centred glass pill nav that marks the section in view, an outlined GitHub pill; a frosted band appears once the page scrolls; below 760 px the pill nav is hidden). Sections are centred, separated by hairlines (`cream / 10%`), about 80 px of vertical padding, a 30 px heading and a one-line lede. Cards are rounded (16–18 px) on `forest-800 / 40%`. Pills for every action.
- Motion: the dot matrix, the terminal replay and its organ lights. Nothing else moves on its own. All of it stops under `prefers-reduced-motion`.

## The dot matrix (`components/DotMatrix.tsx`, client)
An 11 px grid of 2 px dots in four greens (`#2a4e37 #447654 #68ac7b #b0e6bc`), moved by two slow sine waves, dimmed in a soft ellipse fitted to the hero text (re-measured when the web fonts load), and rippled by the mouse (one ripple per 90 ms and 24 px of travel at most, six alive at once; a tap also ripples). Cost control: the waves are separable, so a frame computes one sine per column, per row and per diagonal rather than per dot; ripples only touch dots inside their own box; the bitmap is capped at 2× device pixels; small screens draw at 30 fps; drawing stops while the hero is off screen (IntersectionObserver) or the tab is hidden (visibilitychange). Reduced motion paints one still frame. The canvas is `aria-hidden`, absolutely positioned in the hero (no layout shift), and fades in over a CSS dot pattern that is also the no-script fallback. A "mist horizon" gradient (35 vh) blends the field into the page.

## Page structure (`web/app/page.tsx`, single page)
1. **Hero** (100 svh): mono links to the CLI, CI gate and MCP tabs; headline "Verify what's installed, before it runs."; one-sentence subtitle; a solid cream pill that copies `npm i -g dependency-guard@<version> && depguard scan` (never `npx` inside the scanned project) and a glass pill "Watch it catch a tamper" that scrolls to the demo and replays it. While the package name is not on the npm registry (`release.json` `onRegistry: false`), a line under the actions points to the tarball.
2. **Watch it catch a tamper**: the replay terminal (see Demo recording).
3. **How it works**: five numbered steps, joined by hairlines because the order is the point: Ledger (`package-lock.json`) → Reanimate (npm cache or registry tarball, kept only if it matches the lockfile integrity) → Census (every file, `.bin` link and symlink in `node_modules`) → Autopsy (four organs) → Verdict.
4. **The autopsy crew**: four rounded cards (icon tile, organ name, what it compares, one example critical finding code), then a compact verdict strip: ALIVE exit 0, `? UNVERIFIED` exit 0, MONSTER exit 1, error exit 2, UNKNOWN exit 3, with one note on when UNVERIFIED and UNKNOWN apply.
5. **What it doesn't catch**: six short honest limits, linking to the README for all of them.
6. **Install**: a pill tab switcher (CLI, GitHub Action, MCP, Download) above one code block with Copy and Download. Download saves a real file on every tab: the packed tarball (CLI, Download), a complete workflow `dependency-guard.yml` wrapping the README's steps (Action), and `mcp.json` (MCP); the two text files are `data:` URLs built from the same strings the block shows. The Download tab adds the tarball's file name, size and copyable sha512 SRI.
7. **Built with Kiro**: six mono tiles: `.kiro/specs/`, `.kiro/steering/`, `.kiro/hooks/`, `.kiro/agents/`, `.kiro/settings/mcp.json`, `kiro-power/`, each listing what it holds and linking to it.
8. **Footer** (mono): Dependency Guard, "Kiroween 2026 · Frankenstein category", MIT, GitHub.

The words and snippets live in `app/content.ts` so `test/content.test.ts` can hold them to the repository: the Action steps equal the README's, the MCP config runs `depguard mcp`, every `npx` line starts from `cd ~` with an absolute path, `npx depguard` appears nowhere, the verdict strip uses `EXIT` from `cli/src/types.ts`, the crew's codes exist in `cli/src/catalogue.ts`, and the `/.kiro` tiles match the folders.

## Data flow for downloads
`web/scripts/pack-cli.mjs` runs on `predev` and `prebuild`:
1. `npm ci` (if `../cli/node_modules` is missing) and `npm pack` in `../cli` with destination `web/public/downloads/`.
2. Compute the sha512 SRI and size, write `web/public/downloads/dependency-guard-latest.tgz` (copy), and write `web/app/release.json` `{ version, file, latest, integrity, size, builtAt, onRegistry }` and `web/app/catalogue.json` (the finding catalogue from the built CLI).
Both outputs are git-ignored. The page reads them at build time; `checkAgainstCatalogue` fails the build if a crew card's example code is missing from the catalogue or filed under another organ or severity.

## Navigation
The pill nav reads How it works, Crew, Install, Kiro (the headings, or their short form) and marks the section crossing the upper middle of the viewport with `aria-current`. The header stays fixed at every width, so the mark (a link to the top) is always one tap away. Links to `#install-cli`, `#install-action`, `#install-mcp` and `#install-download` open that tab and scroll to it.

## Demo recording
`web/app/demo-run.json` is a committed recording of a **real** run, captured by `web/scripts/record-demo.mjs`, which executes `cli/scripts/demo.sh` non-interactively with `FORCE_COLOR=1`. It is an array of `{ kind: 'cmd' | 'out', text }`. The terminal component converts SGR colour codes to spans (`web/app/ansi.ts`), types commands, and streams output.

Pacing (`web/app/replay.ts`): the *prologue* (setup and the clean scan, up to the first narration line after the first VERDICT, "# Tamper: …") is shown at once as already printed; typing starts at the tamper, and the MONSTER verdict arrives about 8 s later (whole replay about 9 s). Replay and the hero button play from the same point. Without scripts, and with reduced motion, the terminal shows the whole recording. The organ lights keep the worst patient of a scan on the table (MONSTER over UNKNOWN over ALIVE), so the final frame shows the condemned `is-odd` beside the MONSTER verdict.

## Components (`web/app/components/`)
Client: `DotMatrix.tsx`, `SiteHeader.tsx`, `Terminal.tsx`, `ReplayButton.tsx`, `Tabs.tsx` (WAI-ARIA tabs; without scripts every panel shows under its own heading), `CopyButton.tsx`, `SiteOrigin.tsx`. Server: `CodeBlock.tsx` (label, Copy, Download, build-time highlighting), `TermLine.tsx`, `glyphs.tsx`, `icons.tsx` (the mark, organ icons). Sections are in `web/app/sections/`.
