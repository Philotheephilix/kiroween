# Tasks: MCP server

- [x] 1. `catalogue.ts`: finding catalogue as data (mirrors autopsy-crew design table)
  - _Requirements: 2.3_
- [x] 2. `mcp.ts`: framing, initialize/version negotiation, ping, errors
  - Property tests 1–2
  - _Requirements: 1.1–1.3_
- [x] 3. Tools: autopsy_project, autopsy_package, explain_finding
  - _Requirements: 2.1–2.5_
- [x] 4. Interop test with the official MCP SDK client
  - _Requirements: 1.2, 2.1_
- [x] 5. Wire into Kiro: `.kiro/settings/mcp.json` and `kiro-power/mcp.json`
  - _Requirements: 2.1_
- [x] 6. Field-test fixes: invalid arguments as `isError` results, empty scans and unmatched `only` as `isError`, UNVERIFIED/UNKNOWN wording, no CLI flags in the text, `path` may be a subdirectory or the lockfile
  - Unit tests in `test/mcp.test.ts` (`handleMessage: tools`)
  - _Requirements: 1.3, 2.1, 2.4, 2.6_
- [x] 7. Security fixes: verdict first, fenced untrusted evidence, caps and `evidence: false`; line-length cap, linear framing, at most 4 concurrent tool calls; launcher refusal; global `depguard mcp` in the power
  - Unit tests in `test/mcp.test.ts`
  - _Requirements: 1.4, 2.7_
