# Tasks: Post-mortem (SARIF, seal, advisories)

- [x] 1. Consultants: `ExaminerId`, `ScanOptions.consultants`, examine loop in `scan.ts`, catalogue entries and the design table
  - _Requirements: 2.5, 2.7, 3.2_
- [x] 2. `render/sarif.ts` and `--sarif`
  - Tests in `test/sarif.test.ts`
  - _Requirements: 1.1–1.6_
- [x] 3. `consult/seal.ts`, `depguard seal`, `--against`, `--seal-digest`
  - Tests in `test/consult.test.ts` (round trip, broken, chmod, unsealed, stale, hand edit, pin, MONSTER refusal, `file:` body never acquitted)
  - _Requirements: 2.1–2.8_
- [x] 4. `consult/advisories.ts` and `--advisories`
  - Tests in `test/consult.test.ts` against a fake OSV (batching, MAL filter, retry, unreachable ⇒ exit 2)
  - _Requirements: 3.1–3.7_
- [x] 5. Report, step summary and GitHub Action inputs (`sarif`, `against`, `seal-digest`, `advisories`, output `sarif`)
  - _Requirements: 1.7, 2.8, 2.9, 3.7_
