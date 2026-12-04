# Requirements: Landing site and downloads

## Introduction
`web/` is the public face and the "working app URL": a fast, static Next.js site that explains the problem in one screen, shows a **real** recorded autopsy, and hands people every way to get Autopsy (npm, direct tarball download with its integrity, GitHub Action, MCP for Kiro and other clients, Kiro power).

## Requirement 1: Explain in one screen
1. THE hero SHALL state what the tool does in one headline ("Verify what's installed, before it runs.") and one sentence, a copyable install-and-scan command (`npm i -g autopsy-cli@<version> && autopsy scan`, never `npx` inside the project being scanned, per cli-and-ci Requirement 1.11), and an action that plays the recorded tamper demo. WHILE the package name is not on the npm registry, THE hero SHALL point to the tarball.
2. THE page SHALL show, right after the hero, a terminal that replays a real recorded run: clean install → ALIVE, tamper, rescan → MONSTER.
3. THE replay's first frame SHALL already show the clean scan (ALIVE), and the replay SHALL reach the MONSTER verdict in about 10 seconds or less. Only presentation and pacing may change; the recorded lines are shown as recorded.
4. WHEN the replay ends, THE organ lights SHALL show the patient that decided the scan verdict (the MONSTER), never a clean patient beside a MONSTER verdict.

## Requirement 2: Show the Frankenstein architecture
1. THE site SHALL show how a scan runs, in order: the ledger (lockfile integrity), reanimation of the true body from the npm cache or registry (accepted only if it matches that integrity), the census of `node_modules`, the autopsy, the verdict.
2. THE site SHALL present the four organs of the autopsy crew, what each compares, and an example finding code each can raise, checked against the CLI's catalogue at build time.
3. THE site SHALL state the vote rule (one critical finding ⇒ MONSTER) and every verdict with its exit code: ALIVE 0, `? UNVERIFIED` 0, MONSTER 1, error 2, UNKNOWN 3 (under `--strict`, or when nothing was verified).

## Requirement 3: Downloads and integrations
1. THE install section SHALL offer: `npm i -g autopsy-cli@<version>` then `autopsy scan`, `cd ~ && npx --yes autopsy-cli@<version> scan <absolute path>` run from outside the project, and a direct `.tgz` download built from `cli/` at site build time, showing its file name, size and sha512 SRI, plus commands to install it directly or after checking the SRI. THE site SHALL never show `npx autopsy` (an unrelated package).
2. THE site SHALL show copy-paste snippets for the GitHub Action (the README's steps, with `npm ci --ignore-scripts` before the gate) and the Kiro MCP config for the reader's project (`.kiro/settings/mcp.json` running the globally installed `autopsy mcp`, never `npx` in the workspace), and link the Kiro power.
3. Every code snippet SHALL have a copy button and a Download that saves a real file (the tarball, a complete workflow, or `mcp.json`), and SHALL keep each command on its lines (scrolling inside the snippet, never breaking a token).
4. THE site SHALL list what `.kiro/` and `kiro-power/` hold, as the repository has them.

## Requirement 4: Honesty
1. THE site SHALL list, in at most seven short items, what Autopsy does not catch, as README.md's honest limits state them (malicious-as-published packages, the install-script and CI caveat, npm-only, unverified dot entries, Windows shims, file modes and packages resolved from outside the project, the partial provenance chain, UNKNOWN for bodies it cannot fetch), and SHALL link to the full list. THE site SHALL describe the tool's method truthfully (one runtime dependency; nothing is re-packed).

## Requirement 5: Quality
1. THE site SHALL build with `output: 'export'` and support a `PAGES_BASE_PATH` for GitHub Pages.
2. THE layout SHALL work at 360 px width without horizontal scroll, respect `prefers-reduced-motion`, and meet WCAG AA contrast, with no text smaller than 12 px.
3. THE site SHALL use no client-side analytics, trackers, or third-party requests at runtime.
4. THE navigation labels SHALL match (or shorten) the section headings they lead to, and the header with its link back to the top SHALL stay in view at every width.
5. THE hero's animated background SHALL pause off screen and in hidden tabs, show a still frame under reduced motion, cap its device-pixel cost, be hidden from assistive technology, and cause no layout shift.

## Requirement 6: Pitch deck (/pitch)
1. THE site SHALL serve a seven-slide deck at `/pitch/` (with and without `PAGES_BASE_PATH`), titled "Autopsy — pitch", marked `noindex`, without the landing page's header, linked from the landing footer: the title and one line; the developer laptop as the attack surface (Binance, Bybit, Nx s1ngularity, Shai-Hulud, as researched, Binance never attributed to npm); how they get in (a take-home test through `git clone` and `npm install`, then the same chain from people you trust); never trust other code; how a scan works; when it checks (agent hooks, shims, MCP, CI); published and live.
2. Each slide SHALL be a visual with at most about twelve words of prose; the speaker carries the narrative.
3. THE deck SHALL move forward with →, ↓, Page Down, Space and Enter and back with ←, ↑, Page Up, Backspace and Shift+Space; Home and End jump to the ends, the digits 1–7 to a slide, `f` toggles full screen; a click on the right or left half and a horizontal swipe also navigate. Build steps (the four incidents; the trusted sources) appear one press at a time, and going back lands on the previous slide fully built.
4. THE URL hash SHALL name the slide (`#3`): a reload stays on it and back and forward move between slides.
5. Each slide's animation SHALL replay on arrival. The hero's dot field SHALL run behind every slide with a mood per slide, and SHALL turn deep red (ground and all four tiers, animated over about a second, still alive) on the hack slides and at every MONSTER moment, and green again when the field heals or a verdict clears; cream text on the red ground SHALL keep WCAG AA contrast.
6. THE last slide SHALL claim "Live on npm" only when `release.json` says the registry served this tarball at build time (`onRegistry: true`); otherwise it SHALL say publishing is coming and give the tarball command that works today.
7. THE deck SHALL fit a 16:9 stage letterboxed into any viewport, reflow on a portrait phone (390×844) without horizontal scroll, show each slide's final frame (colours switched at once) under reduced motion, show visible keyboard focus, announce each slide politely to screen readers, and make no third-party requests.

## Requirement 7: A living landing page
1. THE landing page SHALL run the deck's dot field behind the whole page, as one canvas, easing into a mood per section (brightness and tone), turning blood red where the page is about attacks and limits and for a moment when the demo replay reaches MONSTER, and green again after; cream text SHALL keep WCAG AA contrast on the red.
2. THE page SHALL show, as animated drawings that play once when scrolled into view, the four researched incidents (the deck's facts only), how attackers get in (including from trusted people), the checkpoint stopping a tampered package, the scan pipeline with its four organs, and where the checks run (the agent guard's hooks and shims in Kiro and Claude Code, MCP, CI), and SHALL name the agent guard truthfully, as the README describes it.
3. Hovering, focusing or tapping an organ SHALL light it and show its one-line job and an example finding from the CLI's catalogue.
4. THE hero's headline and install command, the Install tabs and their snippets, the honest limits, the `/.kiro` tiles, the footer with its Pitch deck link, and the "not on the npm registry yet" honesty driven by `release.json` SHALL stay.
5. THE page SHALL cause no layout shift and no horizontal scroll at 360, 390, 768 and 1440 px, pass axe, show final frames under reduced motion, keep keyboard focus visible (the organs included), make no third-party requests, and stay close to its former height.

