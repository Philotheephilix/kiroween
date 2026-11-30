---
inclusion: always
---

# Product: Dependency Guard

**One line:** Dependency Guard reanimates every npm package from its dead, published sources and runs an autopsy crew to decide whether the copy in `node_modules` is the real body (**ALIVE**) or something stitched together after publication (**MONSTER**).

## The problem
`npm install` checks the tarball's integrity once, at download time. After that, nothing re-checks the files sitting in `node_modules`. Malware or an attacker on a developer laptop can append one line to an installed file, or add a `postinstall`, and that code runs on every build until someone wipes the folder. Your lockfile verifies the *download*. Nothing verifies what's on your disk *now*.

## Who it is for
- Developers who want a one-command answer to "is the code I'm about to run still the code that was published?"
- CI pipelines (GitHub Actions), where a tampered dependency should fail the build.
- AI agents and IDEs (via MCP) that need to verify a dependency before trusting it.

## The Frankenstein idea (load-bearing, not decoration)
1. **Dead sources** are stitched into one *true body*: the lockfile integrity (the ledger), the npm cache / registry tarball, and the registry's signature + provenance attestations.
2. **The autopsy crew**: four independent examiners, each looking at one organ:
   - `byte-diff`: do the installed files match the true body, byte for byte?
   - `script-sniffer`: was an install script stitched in, and does the altered code reach for secrets, shells or the network?
   - `provenance`: does the registry vouch for this integrity (ECDSA signature), and does any SLSA provenance bind to this exact tarball?
   - `graph-drift`: does the installed graph match the ledger (stray limbs, version drift, swapped identities, forged ledger flags), and is everything else Node could load from `node_modules` accounted for (loose files, unlisted folders, links, `.bin` entries)?
3. **The vote**: a body is **ALIVE** only if no examiner condemns it. One condemning organ makes it a **MONSTER**. If the true body cannot be reanimated, the verdict is **UNKNOWN**, never a silent pass: a scan with some UNKNOWN bodies and no MONSTER reads **`? UNVERIFIED`**, and one that verified nothing is UNKNOWN.
4. **Consultants** (opt-in, `.kiro/specs/post-mortem`): the `seal` (a recorded trusted install, `--against`) and `advisories` (OSV malware advisories, `--advisories`) examine after the crew and vote the same way. They can condemn, never acquit: an UNKNOWN body stays UNKNOWN.

## Voice
Gothic-laboratory metaphors in the *presentation* (ALIVE / MONSTER, organs, reanimation). Facts in the *evidence*: every finding names the file, the hash, the line, the URL. Never sacrifice clarity for the theme.

## Honest limits (always state them)
- A package that is malicious **as published** (typosquat, hijacked maintainer) matches its own hash. The crew catches *post-publication* tampering, not upstream evil; the opt-in `--advisories` consultant catches such a release only once an OSV malware advisory (`MAL-…`) names it.
- `postinstall`-triggered scans are a convenience. A malicious package can run first. CI is the trustworthy gate, with `npm ci --ignore-scripts` before it: once an install script has run on a runner, no later step on it can be fully trusted.
- npm (lockfile v2/v3) only, hoisted or linked (`node_modules/.store`). A `node_modules` laid out by pnpm, yarn berry or bun is refused with exit 2, never misjudged.
- Dot entries of `node_modules` other than `.bin` and `.store` (`.cache`, `.vite`, generated `node_modules/.prisma`) are not verified, though Node can require some of them. `.bin` entries are checked on POSIX only (Windows cmd-shims are not).
- Only the project's own `node_modules` tree: packages Node resolves from outside it (parent directories, `NODE_PATH`) are out of scope. The crew compares file contents, not modes; a seal (`depguard seal`, then `--against`) records the executable bit.
- Offline, a body missing from the npm cache (including a drift to an uncached version) is UNKNOWN. Registries that need authentication are not supported (UNKNOWN).
- Install scripts may legitimately grow files (native builds). These are recorded as `FILE_GROWN` (info): never condemned, and shown in the report only with `--verbose`. Patch-package patches and esbuild-style binary transplants are scars (warn).
