# Tasks: CLI, live autopsy view and CI gate

- [ ] 1. `scan.ts`: planPatients, reanimationTarget, memoised bodyOf, resolveDependency, concurrency pool, events, sorting, absent list
  - _Requirements: 1.1–1.6_
- [ ] 2. `render/ansi.ts` + `render/report.ts` (plain report)
  - Property tests 2–3
  - _Requirements: 2.2–2.5_
- [ ] 3. `render/live.ts` TTY view
  - _Requirements: 2.1_
- [ ] 4. `render/github.ts` annotations and step summary
  - _Requirements: 4.1_
- [ ] 5. `cli.ts` argument parsing, modes, exit codes
  - Property tests 1, 4
  - _Requirements: 2.6, 3.1_
- [ ] 6. `action.yml` composite action + `.github/workflows/ci.yml` (tests, tamper e2e, dogfood on own dependencies)
  - _Requirements: 4.2, 4.3_
- [ ] 7. `cli/scripts/demo.sh`
  - _Requirements: 5.1_
