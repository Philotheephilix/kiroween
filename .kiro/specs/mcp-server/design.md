# Design: MCP server

```ts
// cli/src/mcp.ts
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[]; // newest first
export interface McpIo { input: NodeJS.ReadableStream; output: NodeJS.WritableStream; log?: (msg: string) => void }
export function startMcpServer(io: McpIo, deps?: { scan?: typeof scan; version?: string }): { closed: Promise<void> };
export async function handleMessage(msg: unknown, deps): Promise<object | undefined>; // pure-ish; undefined for notifications
// cli/src/catalogue.ts: the finding catalogue as data (shared by MCP explain_finding and docs)
export const CATALOGUE: Record<string, { organ: OrganId; severity: Severity; meaning: string; remedy: string }>;
```
Line framing: buffer stdin, split on `\n`, ignore blank lines, and handle each message concurrently. Responses are written as `JSON.stringify(msg) + '\n'`. The server exits when stdin ends, after in-flight requests finish.

Tool results use `content: [{ type: 'text', text }]`. `checkArguments` returns a message instead of throwing, and `callTool` turns it into `isError: true`; `-32602` stays for a missing tool name or an unknown tool. `autopsy_project` uses `gate.ts` like the CLI: `locateProject` for `path`, `onlyError(…, 'only')` and `emptyScanError` (both `isError`), and `gateResult` for the verdict. Its text is `formatReport(result, { style: plain, agent: true })`: no rule and no CLI flags. When the negotiated version is ≥ `2025-06-18`, they also carry `structuredContent` and the tool definitions include `outputSchema`.

## Correctness properties
- **Property 1: One response per request.** *For any* sequence of requests with distinct ids (valid or not), the server writes exactly one response per id and none for notifications. **Validates: Requirements 1.1, 1.3**
- **Property 2: stdout stays clean.** *For any* input, every line written to stdout parses as a JSON-RPC 2.0 message. **Validates: Requirement 1.1**

## Interop test
`cli/test/mcp.test.ts` spawns `node dist/cli.js mcp` and drives it with the official `@modelcontextprotocol/sdk` client (dev dependency): initialize, list tools, then call `autopsy_project` on a fixture project.

Untrusted content: `agentText(head, body)` returns the verdict line and next step, the `UNTRUSTED` notice, and the report in a fence one backtick longer than the longest run inside (at least three), cut at `MAX_TEXT_CHARS`. `forAgent()` caps each finding's `detail` at `MAX_DETAIL_CHARS`, or drops it for `evidence: false`. Framing keeps the current line as a list of chunks and searches only each new chunk for `\n`; a line over `MAX_LINE_CHARS` gets one `-32700` and is skipped to its end. `createLimiter(MAX_CONCURRENT_TOOLS)` queues autopsy calls.

