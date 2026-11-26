# Tasks: Landing site and downloads

- [x] 1. Scaffold Next.js app in `web/` (App Router, TypeScript, static export, basePath from `PAGES_BASE_PATH`)
  - _Requirements: 5.1_
- [x] 2. `scripts/pack-cli.mjs`: tarball + SRI + release.json
  - _Requirements: 3.1_
- [x] 3. `scripts/record-demo.mjs` + committed `demo-run.json` from a real run; `Terminal.tsx` replay with ANSI colours
  - _Requirements: 1.2_
- [x] 4. Hero, Plates I–IV, Downloads, Limits, Footer
  - _Requirements: 1.1, 2.1–2.3, 3.1–3.3, 4.1_
- [x] 5. Responsive + reduced-motion + contrast pass; Playwright screenshots at 390 px and 1440 px
  - _Requirements: 5.2, 5.3_
- [ ] 6. GitHub Pages workflow (`.github/workflows/pages.yml`): workflow written (build job `contents: read` only, no configure-pages step); tick after the repository owner enables Pages (Source: GitHub Actions) and the first deployment succeeds
  - _Requirements: 5.1_
- [x] 7. Replay pacing and end state: prologue shown at once, typing from the tamper, MONSTER patient kept on the table, hero "Watch it catch a tamper" plays it (`replay.ts`, `Terminal.tsx`, `ReplayButton.tsx`; `test/replay.test.ts`)
  - _Requirements: 1.1, 1.3, 1.4_
- [x] 8. Field-test fixes: H1 sizes at 360–1440 px, snippets scroll instead of breaking tokens, 12 px text floor, nav labels match headings, sticky one-row bar from 720 px and back-to-top below, Kiro MCP snippet labelled for the reader's project, `FILE_GROWN` described as info, no Replay control without scripts (audited at 360/390/768/1440 px with base path `/kiroween`)
  - _Requirements: 3.2, 3.3, 4.1, 5.2, 5.4_
- [x] 9. Docs consistency after the hardening round: hero, Downloads and Plate IV install commands pinned to the packed version and never `npx` inside the scanned project (global `depguard`, `depguard mcp` for MCP and the power), action snippet with `npm ci --ignore-scripts` and `npm rebuild`, exit 3 when nothing was verified, limits as README.md states them; demo re-recorded with `depguard scan` (audited at 360/390/1440 px with base path `/kiroween`)
  - _Requirements: 1.1, 3.1, 3.2, 4.1_
