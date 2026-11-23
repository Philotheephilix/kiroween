# dependency-guard

**Is the code in `node_modules` still the code that was published?**

`npm install` verifies each tarball once, at download time. After that, nothing re-checks the files on disk. Dependency Guard rebuilds every installed package from its published sources: the lockfile integrity, the npm cache or registry tarball, and the registry signature and SLSA provenance. An autopsy crew of four examiners then rules each copy **ALIVE** (it matches what was published), a **MONSTER** (something was stitched in after publication) or **UNKNOWN** (the published body could not be rebuilt).

One runtime dependency (`diff`). Node.js 22 or newer. npm lockfiles v2/v3.

## Usage

```sh
npx dependency-guard scan            # autopsy of the project in the current directory
npx dependency-guard scan path/to/project

npm i -g dependency-guard            # installs the `depguard` command
depguard scan --strict
```

> `npx depguard` runs a different, unrelated npm package. Use `npx dependency-guard`.

In a terminal you get a live view: a progress bar and the packages on the table, with four organ lights each. Elsewhere (pipes, CI) you get a plain report that ends with a verdict line and a next step.

Here is the plain report after one line was appended to `node_modules/is-odd/index.js` (exit code 1):

```
⚰  Dependency Guard 0.1.0 · autopsy of /tmp/tmp.xfEFZIbl4e/depguard-demo
   ledger package-lock.json (v3) · 2 bodies · online

☠ MONSTER  is-odd@3.0.1  node_modules/is-odd
   ✗ byte-diff       index.js altered after publication (+1 −0)
       ✗ FILE_MODIFIED index.js altered after publication (+1 −0)
         + // MALICIOUS: steal env
   ✓ script-sniffer  no install scripts stitched in
   ✓ provenance      registry signature verified
   ✓ graph-drift     matches the ledger

✓ ALIVE    is-number@6.0.0  node_modules/is-number

────────────────────────────────────────────────────────
VERDICT ☠ MONSTER · 1 monster · 1 alive · 0 unknown · 2 examined in 0.15s
Something was stitched into node_modules after publication. Reinstall with `npm ci` and find out how it got there.
```

## Options

| Flag | Meaning |
|---|---|
| `scan [dir]` | The autopsy (the default command). `dir` holds `package-lock.json` or `npm-shrinkwrap.json`. Default: `.` |
| `mcp` | Serve the autopsy as MCP tools over stdio (see below) |
| `--offline` | Use the npm cache only and never touch the network. The provenance organ abstains, and bodies missing from the cache are UNKNOWN |
| `--strict` | Exit 3 when any body is UNKNOWN |
| `--only <name>` | Examine only this package, at every install path. Repeatable, or comma-separated |
| `--json` | Print one `ScanResult` JSON document on stdout and nothing else |
| `--all` | List every ALIVE body (by default they are listed only when 40 or fewer were examined) |
| `--verbose` | Also show info findings (signatures verified, published install scripts, files grown by native builds) |
| `--concurrency <n>` | Packages examined at once (default 8) |
| `--registry <url>` | Registry (default: `$npm_config_registry` or `https://registry.npmjs.org`) |
| `--cache <dir>` | npm cache root, the directory that holds `_cacache` (default: `$npm_config_cache` or `~/.npm`) |
| `--no-color`, `--color` | Turn colour off or force it on. `NO_COLOR` and `FORCE_COLOR` are honoured too |
| `-v`, `--version` / `-h`, `--help` | Version / usage |

Behind an HTTPS proxy, set `NODE_USE_ENV_PROXY=1` so Node's `fetch` uses `HTTPS_PROXY`.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | ALIVE: no examined body was condemned |
| `1` | MONSTER: at least one body has a critical finding |
| `2` | Error: bad arguments, no lockfile, unreadable or v1 lockfile |
| `3` | UNKNOWN under `--strict`: some body could not be rebuilt |

## The crew and the vote

| Organ | Question |
|---|---|
| `byte-diff` | Do the installed files match the true body, byte for byte? |
| `script-sniffer` | Was an install script stitched in, and does altered code reach for secrets, shells or the network? |
| `provenance` | Does the registry's ECDSA signature vouch for this integrity, and does SLSA provenance bind to this exact tarball? |
| `graph-drift` | Does the installed graph match the lockfile (strays, version drift, swapped identities)? |

One critical finding from any organ makes a MONSTER. A body that cannot be rebuilt is UNKNOWN, never a silent pass. Differences with a known, benign cause are reported as scars, not tampering: patch-package patches (`PATCHED`), native builds (`FILE_GROWN`), esbuild's binary hard-link (`TRANSPLANT`) and npm's shebang fix (`NPM_BIN_SHEBANG_FIXED`).

Every finding has a stable code. The catalogue, with meaning and remedy for each code, is in the [autopsy-crew design](https://github.com/Philotheephilix/kiroween/blob/main/.kiro/specs/autopsy-crew/design.md#finding-catalogue) and in [`src/catalogue.ts`](https://github.com/Philotheephilix/kiroween/blob/main/cli/src/catalogue.ts). The MCP tool `explain_finding` answers from it.

## JSON output

`--json` prints one `ScanResult` (types in [`src/types.ts`](https://github.com/Philotheephilix/kiroween/blob/main/cli/src/types.ts)) and nothing else on stdout:

```jsonc
{
  "tool": { "name": "dependency-guard", "version": "0.1.0" },
  "root": "/tmp/tmp.xfEFZIbl4e/depguard-demo",
  "lockfile": "/tmp/tmp.xfEFZIbl4e/depguard-demo/package-lock.json",
  "lockfileVersion": 3,
  "offline": false,
  "verdict": "MONSTER",
  "summary": { "examined": 2, "alive": 1, "monster": 1, "unknown": 0, "durationMs": 134 },
  "patients": [
    {
      "id": "node_modules/is-odd",
      "name": "is-odd",
      "version": "3.0.1",
      "verdict": "MONSTER",
      "organs": [
        {
          "organ": "byte-diff",
          "vote": "monster",
          "summary": "index.js altered after publication (+1 −0)",
          "findings": [
            {
              "organ": "byte-diff",
              "severity": "critical",
              "code": "FILE_MODIFIED",
              "message": "index.js altered after publication (+1 −0)",
              "file": "index.js",
              "detail": "+ // MALICIOUS: steal env"
            }
          ]
        }
        // … script-sniffer, provenance and graph-drift reports
      ],
      "bodySource": "cache"
    }
    // … node_modules/is-number, ALIVE
  ],
  "absent": []
}
```

The example above is abridged. A patient that could not be rebuilt carries `reanimationError: { reason, message }` instead of `bodySource`. `absent` lists lockfile entries with nothing on disk (`reason`: `optional`, `dev`, `peer` or `missing`); they never change the verdict.

Patients are sorted MONSTER first, then UNKNOWN, then ALIVE, then by install path. Apart from `durationMs`, the same disk, lockfile and sources always give the same result.

## In CI

When `GITHUB_ACTIONS=true`, the CLI writes an `::error` annotation for every critical finding and appends an autopsy table to `$GITHUB_STEP_SUMMARY`. The repository ships a GitHub Action:

```yaml
- uses: actions/setup-node@v5
  with:
    node-version: 22
- run: npm ci
- uses: Philotheephilix/kiroween@main   # pin a commit SHA in production
  with:
    path: .
    strict: true
```

## MCP server

`depguard mcp` speaks MCP over stdio (JSON-RPC 2.0, one message per line; logs go to stderr). It has three read-only tools:

| Tool | Arguments | Returns |
|---|---|---|
| `autopsy_project` | `path`, optional `offline`, `strict`, `only` | The plain report, plus `structuredContent` `{ verdict, summary, patients }` (non-ALIVE or scarred patients only) |
| `autopsy_package` | `path`, `name`, optional `offline` | Every organ report for every install path of that package |
| `explain_finding` | `code` | Organ, severity, meaning and remedy of a finding code |

A failed scan (no lockfile, bad path) comes back as a tool result with `isError: true`.

```json
{ "mcpServers": { "dependency-guard": { "command": "npx", "args": ["-y", "dependency-guard", "mcp"] } } }
```

For Kiro, a power with this server and an `autopsy` skill lives in [`kiro-power/`](https://github.com/Philotheephilix/kiroween/tree/main/kiro-power).

## From code

```js
import { scan, formatReport } from 'dependency-guard';

const result = await scan({ dir: process.cwd(), strict: true });
if (result.verdict !== 'ALIVE') process.exitCode = 1;
```

## Limits

- A package that is malicious **as published** (typosquat, hijacked maintainer) matches its own hash. Dependency Guard catches post-publication tampering, not upstream evil.
- A scan from a `postinstall` script is a convenience: a malicious package can run first. CI is the trustworthy gate.
- npm only (lockfile v2/v3), hoisted or linked (`node_modules/.store`) layout; a `node_modules` laid out by pnpm, yarn berry or bun is refused with exit 2. Dot entries of `node_modules` other than `.bin` and `.store` (`.cache`, `.vite`, generated `.prisma`, which Node can still require) are not examined, and `.bin` entries are checked on POSIX only (Windows cmd-shims are not). Registries that need authentication are not supported: their bodies are UNKNOWN.
- The provenance organ checks the registry signature, the SLSA subject digest and the DSSE signature. It does not check the Fulcio certificate chain or Rekor inclusion. `npm audit signatures` does.
- It reads and never writes: not `node_modules`, not the npm cache, not the lockfile.

## License

MIT
