---
inclusion: fileMatch
fileMatchPattern: ["cli/src/crew/**", "cli/test/crew*", "cli/src/verdict.ts"]
---

# Writing or changing an autopsy organ

- An organ is an `Examiner` (`cli/src/types.ts`): `{ organ, title, examine(ctx) }`. It must not throw. Unexpected errors become a `warn` finding with code `ORGAN_ERROR` and vote `abstain`.
- Vote with `voteFrom(findings, examined)` from `verdict.ts`. Never hand-roll the vote.
- Severity discipline:
  - `critical` only when the evidence alone proves post-publication tampering or a forged ledger. One critical finding makes a MONSTER, so false positives are product bugs.
  - `warn` for scars that are suspicious but explainable (missing files, stale installs, explained transplants/patches, suspicious capabilities in altered code).
  - `info` for context (published install scripts, files grown by a published install script, provenance source repo).
- Use codes from the catalogue in `.kiro/specs/autopsy-crew/design.md`. A new code needs a catalogue entry first.
- `summary` is ≤ 60 characters, present tense, no trailing period.
- Organs read; they never write. They may call `ctx.registry` (null offline) and `ctx.bodyOf()`.
