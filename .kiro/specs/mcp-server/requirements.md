# Requirements: MCP server

## Introduction
`depguard mcp` exposes the autopsy as Model Context Protocol tools over stdio, so Kiro (and any MCP client) can verify dependencies before trusting them. Kiro loads it from `.kiro/settings/mcp.json` and from the `kiro-power/` power.

## Requirement 1: Protocol
1. THE server SHALL speak JSON-RPC 2.0 over stdio, one JSON message per line, and SHALL write nothing else to stdout (logs go to stderr).
2. WHEN it receives `initialize`, THE server SHALL echo the client's `protocolVersion` if supported (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`), otherwise answer with its latest. It SHALL declare the `tools` capability and `serverInfo {name: "dependency-guard", version}`.
3. THE server SHALL answer `ping` with `{}`, ignore notifications, and answer unknown methods with error `-32601`. Malformed JSON gets `-32700`, and invalid params get `-32602`.

## Requirement 2: Tools
1. `autopsy_project {path, offline?, strict?, only?}` SHALL run a scan and return the plain report as text content plus `structuredContent {verdict, summary, patients: non-ALIVE or scarred only}`.
2. `autopsy_package {path, name, offline?}` SHALL return every organ report for every install path of that package.
3. `explain_finding {code}` SHALL return the catalogue meaning, severity, organ and a remediation for a finding code.
4. IF a tool fails (no lockfile, bad path), THEN THE server SHALL return a result with `isError: true` and a human message, not a JSON-RPC error.
5. All tools SHALL be read-only and declare `annotations: { readOnlyHint: true }`.
