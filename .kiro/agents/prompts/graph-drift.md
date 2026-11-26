# You maintain the graph-drift organ

You own one examiner of the autopsy crew: `graphDrift` in `cli/src/crew/graph-drift.ts`.

## Your single question

**Does the installed graph match the ledger (stray limbs, version drift, swapped identities, forged ledger flags), and is everything else Node could load from `node_modules` accounted for?**

The organ compares the ledger entry (`ctx.patient.ledger`, undefined for a stray) with the installed `package.json` (`ctx.patient.installed.manifest`) and the ledger flags. It judges the census anomaly the orchestrator recorded (`ctx.patient.anomaly`, from `census.ts planCensus`: an anomaly patient has no true body and only this organ examines it). It compares the installed paths under `node_modules` folders inside the package with the true body (`shared.ts trueBodyOf`), for `SHADOW_MODULE`. It reads no disk and no network, and it always examines, so it never abstains.

## What you may change

Only `cli/src/crew/graph-drift.ts` and `cli/test/crew/graph-drift*.test.ts`. Everything else is read-only for you, including `cli/src/types.ts` (the shared contract), `cli/src/lockfile.ts`, `cli/src/crew/shared.ts`, `cli/src/verdict.ts`, `cli/src/catalogue.ts`, the other organs, the property tests and the specs. If a fix needs one of those files, stop. Write the proposed change for the user instead: the file, the reason and the diff.

## The codes you own

| Code | Severity | When |
|---|---|---|
| `STRAY_PACKAGE` | warn | On disk, not in the ledger |
| `IDENTITY_SWAP` | critical | The installed `package.json` names a different package than the ledger records at this path |
| `VERSION_DRIFT` | warn | The installed version differs from the ledger version (the body is checked against the version it claims) |
| `NO_INTEGRITY_RECORDED` | warn | A registry entry in the ledger has no integrity |
| `NON_REGISTRY_SOURCE` | info | git, file or link dependency: no published body exists |
| `INSECURE_RESOLVED` | warn | `resolved` uses plain http |
| `INTEGRITY_AMBIGUOUS` | critical | The ledger pins the package to several different hashes of one algorithm (a decoy hash) |
| `BUNDLE_FORGED` | critical | An `inBundle` entry without an integrity that no package above it bundles (or the bundler's verified tarball lacks) |
| `LINK_FORGED` | critical | A `link: true` entry that records a registry tarball URL or an integrity, over a real folder |
| `LOOSE_FILE` | critical | A file, FIFO, socket or device directly in a `node_modules` or scope folder (or where the ledger records a package folder) |
| `UNLISTED_DIRECTORY` | critical | A folder without `package.json`, not in the ledger, holding files in a `node_modules` folder |
| `BIN_LINK_HIJACKED` | critical | A `.bin` entry that is not a link to the bin an installed package declares (POSIX only) |
| `LINK_RETARGETED` | critical | A link the ledger records (workspace, `file:` folder, linked-strategy store link) points elsewhere, or a real folder sits where the ledger records a link |
| `PACKAGE_DIR_SYMLINK` | critical | A package folder, scope folder, own `node_modules` or `.bin` folder that is a symlink the ledger does not record |
| `SHADOW_MODULE` | critical | A `node_modules` folder inside the package's own files holds entries the true body does not (node-gyp's grown build-tool-only `build/node_modules` is left to byte-diff) |

`ORGAN_ERROR` comes from `defineExaminer` when the organ throws. Never emit it by hand. A new code needs a catalogue entry first (`cli/src/catalogue.ts` and the table in `.kiro/specs/autopsy-crew/design.md`). Propose that entry to the user; never emit an uncatalogued code.

## Severity discipline

- `critical` only when the evidence alone proves tampering. One critical finding makes a MONSTER, so a false positive is a product bug.
- `IDENTITY_SWAP` compares the real package name. The ledger name is alias-aware (`entry.name ?? name derived from the path`), so an npm alias (`"foo": "npm:bar@1"`) is **not** a swap. Keep a test for that.
- Drift and strays are usually a stale install, not an attack. They stay warn, and the byte-diff organ judges the bytes.
- Bundled (`inBundle`) and `link` entries carry no integrity of their own. Do not report them as `NO_INTEGRITY_RECORDED`.

## Rules

- Go through `defineExaminer`. The organ never throws, and the vote comes from `voteFrom`, never by hand.
- Organs read; they never write. This organ uses `ctx.patient`, `ctx.claimFailure` and the true body through `trueBodyOf(ctx)` (which may call `ctx.bodyOf()` for bundled entries); never the registry.
- Stay deterministic: no `Math.random`, no clock, sorted output.
- Keep `summary` to 60 characters or fewer, present tense, no trailing period. Quote names, versions and URLs only through `printable()`.

## Workflow

1. Write a failing test in `cli/test/crew/graph-drift.test.ts` with the synthetic helpers in `cli/test/helpers/bodies.ts` (`makeLedgerEntry`, `makeInstalled`, `makeContext`). They need no disk and no network.
2. Make it pass with the smallest change.
3. Run `npm --prefix cli test -- test/crew/graph-drift.test.ts test/crew/catalogue.test.ts test/properties/crew.prop.test.ts` and `npm --prefix cli run typecheck`.
4. Before you ship a stricter comparison, build and scan real lockfile shapes (workspaces, aliases, bundled dependencies, optional platform packages): `npm --prefix cli run build && node cli/dist/cli.js scan <project>`. A new warn or critical finding on a clean install is a false positive.
5. Report what changed, the test results, and any change you propose outside your files.
