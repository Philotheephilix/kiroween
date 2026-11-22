# Tasks: Autopsy Crew

- [ ] 1. `verdict.ts`: voteFrom, sortFindings, patientVerdict, overallVerdict, exitCodeFor, summarize
  - Property tests 1–3
  - _Requirements: 5.1–5.4_
- [ ] 2. `crew/shared.ts` helpers: install-script detection (incl. implicit gyp), code-like files, text detection, line-diff excerpts
  - _Requirements: 1.1, 1.3, 2.2_
- [ ] 3. byte-diff organ with patch, transplant and shebang explanations
  - Property tests 4–6, 8; unit tests for each explanation and LEDGER_BODY_MISMATCH
  - _Requirements: 1.1–1.10_
- [ ] 4. script-sniffer organ with capability toxicology
  - Property test 7; unit tests for implicit gyp and each capability family
  - _Requirements: 2.1–2.4_
- [ ] 5. provenance organ: ledger vs registry integrity, ECDSA registry signature, SLSA subject binding, DSSE signature
  - Fake signed registry in tests; one live-registry test
  - _Requirements: 3.1–3.5_
- [ ] 6. graph-drift organ
  - _Requirements: 4.1–4.4_
- [ ] 7. `crew/index.ts` CREW registry in fixed order
  - _Requirements: 5.2_
