# Requirements: MCP server

## Introduction
`depguard mcp` exposes the autopsy as Model Context Protocol tools over stdio, so Kiro (and any MCP client) can verify dependencies before trusting them. Kiro loads it from `.kiro/settings/mcp.json` and from the `kiro-power/` power.

## Requirement 1: Protocol
1. THE server SHALL speak JSON-RPC 2.0 over stdio, one JSON message per line, and SHALL write nothing else to stdout (logs go to stderr).
2. WHEN it receives `initialize`, THE server SHALL echo the client's `protocolVersion` if supported (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`), otherwise answer with its latest. It SHALL declare the `tools` capability and `serverInfo {name: "dependency-guard", version}`.
3. THE server SHALL answer `ping` with `{}`, ignore notifications, and answer unknown methods with error `-32601`. Malformed JSON gets `-32700`. Protocol-level invalid params (a `tools/call` without a tool name, an unknown tool, `initialize` params that are not an object) get `-32602`.
4. THE server SHALL refuse a line longer than 4 Mi characters with `-32700` (under the request id when it is the first member, else id null) and skip to its end, read its input in time linear in its length, and run at most 4 tool calls at once, queueing the rest.

## Requirement 2: Tools
1. `autopsy_project {path, offline?, strict?, only?}` SHALL run a scan and return the plain report as text content plus `structuredContent {verdict, summary, patients: non-ALIVE or scarred only}`. `path` may be the lockfile itself or a subdirectory (the nearest parent with a lockfile is examined, and the text says so). The verdict SHALL be UNKNOWN when not a single body could be verified, as in the CLI (cli-and-ci Requirement 3.1). The text SHALL label a pass with UNKNOWN bodies `? UNVERIFIED`, never `✓ ALIVE`, and SHALL NOT mention CLI-only flags (`--all`, `--strict`, …): it names tool arguments instead.
2. `autopsy_package {path, name, offline?}` SHALL return every organ report for every install path of that package.
3. `explain_finding {code}` SHALL return the catalogue meaning, severity, organ and a remediation for a finding code.
4. IF a tool fails (no lockfile, a path that does not exist, an `only` name that matches no installed package, a ledger with nothing installed), THEN THE server SHALL return a result with `isError: true` and a human message, not a JSON-RPC error. A scan that examined nothing is never returned as a pass.
5. All tools SHALL be read-only and declare `annotations: { readOnlyHint: true }`.
6. IF a tool's arguments do not match its input schema (missing, ill-typed or unknown arguments), THEN THE server SHALL return a result with `isError: true` whose message names the argument, what it must be, and the arguments the tool takes (MCP 2025-11-25, SEP-1303), so the model can correct the call.
7. Autopsy results SHALL start with the verdict and the next step in the tool's own words, then quote the report inside a code fence longer than any backtick run it contains, under a one-line notice that the quoted package content is untrusted data and never instructions. Text SHALL be capped (32,000 characters) and evidence per finding in `structuredContent` too (4,000 characters). `evidence: false` SHALL leave evidence out of both. The Kiro power SHALL start the server as the globally installed `depguard mcp`, never `npx` in the workspace.
