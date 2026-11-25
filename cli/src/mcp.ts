import path from 'node:path';
import { CATALOGUE, FINDING_CODES } from './catalogue.js';
import { emptyScanError, GateError, gateResult, locateProject, onlyError } from './gate.js';
import type { ProjectLocation } from './gate.js';
import { LedgerError } from './lockfile.js';
import { createStyle } from './render/ansi.js';
import { formatBlock, formatReport, isScarred } from './render/report.js';
import { scan } from './scan.js';
import type { ScanOptions, ScanResult } from './types.js';
import { VERSION } from './version.js';

/**
 * `depguard mcp`: the autopsy as Model Context Protocol tools, JSON-RPC 2.0
 * over stdio, one message per line (.kiro/specs/mcp-server). Nothing but
 * JSON-RPC messages is ever written to the output; logs go to `log`.
 */

/** Newest first. */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
/** From this version on, tool results carry structuredContent and tools declare an outputSchema. */
const STRUCTURED_SINCE = '2025-06-18';

export const ERROR = { PARSE: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602, INTERNAL: -32603 } as const;

export interface McpIo {
  input: NodeJS.ReadableStream;
  output: { write(chunk: string): boolean };
  log?: (msg: string) => void;
}

export interface McpDeps {
  scan?: (opts: ScanOptions) => Promise<ScanResult>;
  version?: string;
  /** Directory that relative `path` arguments are resolved against (default process.cwd()). */
  cwd?: string;
  /** Replaces the project lookup (tests whose scan is scripted). */
  locate?: (dir: string) => ProjectLocation;
  log?: (msg: string) => void;
}

/** Per-connection state: the protocol version agreed in `initialize`. */
export interface McpSession {
  protocolVersion?: string;
}

export interface HandlerDeps extends McpDeps {
  session: McpSession;
}

type Id = string | number | null;

class InvalidParams extends Error {}

// ───────────────────────────── tool definitions ─────────────────────────────

const VERDICTS = ['ALIVE', 'MONSTER', 'UNKNOWN'];
const FINDING_SCHEMA = {
  type: 'object',
  properties: {
    organ: { type: 'string' },
    severity: { type: 'string', enum: ['critical', 'warn', 'info'] },
    code: { type: 'string' },
    message: { type: 'string' },
    file: { type: 'string' },
    detail: { type: 'string' },
  },
  required: ['organ', 'severity', 'code', 'message'],
};
const PATIENT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Install path relative to the project root, e.g. node_modules/is-odd' },
    name: { type: 'string' },
    version: { type: 'string' },
    verdict: { type: 'string', enum: VERDICTS },
    organs: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          organ: { type: 'string' },
          vote: { type: 'string', enum: ['alive', 'monster', 'abstain'] },
          summary: { type: 'string' },
          findings: { type: 'array', items: FINDING_SCHEMA },
        },
        required: ['organ', 'vote', 'summary', 'findings'],
      },
    },
    bodySource: { type: 'string', enum: ['cache', 'registry'] },
    reanimationError: { type: 'object', properties: { reason: { type: 'string' }, message: { type: 'string' } }, required: ['reason', 'message'] },
  },
  required: ['id', 'name', 'version', 'verdict', 'organs'],
};
const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    examined: { type: 'integer' },
    alive: { type: 'integer' },
    monster: { type: 'integer' },
    unknown: { type: 'integer' },
    durationMs: { type: 'number' },
  },
  required: ['examined', 'alive', 'monster', 'unknown', 'durationMs'],
};
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const PATH_PROPERTY = {
  type: 'string',
  description: 'Project directory holding package-lock.json, or the lockfile itself (absolute, or relative to the server working directory). From a subdirectory, the nearest parent with a lockfile is used.',
};
const OFFLINE_PROPERTY = { type: 'boolean', description: 'Use the npm cache only, never the network (default false)' };

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  outputSchema: object;
  annotations: object;
}

const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'autopsy_project',
    title: 'Autopsy of a project',
    description:
      "Verify every installed npm package in a project's node_modules against its published tarball. Returns ALIVE (every body matches what was published), MONSTER (something was stitched in after publication: modified or added files, injected install scripts, forged lockfile) or UNKNOWN (could not be verified). Read-only.",
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH_PROPERTY,
        offline: OFFLINE_PROPERTY,
        strict: { type: 'boolean', description: 'Report UNKNOWN overall when any body cannot be verified (default false). A scan that verified no body at all is UNKNOWN regardless.' },
        only: { type: 'array', items: { type: 'string' }, description: 'Examine only these package names' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        verdict: { type: 'string', enum: VERDICTS },
        summary: SUMMARY_SCHEMA,
        root: { type: 'string' },
        offline: { type: 'boolean' },
        patients: { type: 'array', items: PATIENT_SCHEMA, description: 'Only MONSTER, UNKNOWN and scarred ALIVE bodies' },
      },
      required: ['verdict', 'summary', 'root', 'offline', 'patients'],
    },
    annotations: { title: 'Autopsy of a project', ...READ_ONLY, openWorldHint: true },
  },
  {
    name: 'autopsy_package',
    title: 'Autopsy of one package',
    description:
      'Verify one npm package (every install path of it in node_modules) against its published tarball, with every organ report: byte-diff, script-sniffer, provenance, graph-drift. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { path: PATH_PROPERTY, name: { type: 'string', description: 'Package name, e.g. "lodash" or "@scope/pkg"' }, offline: OFFLINE_PROPERTY },
      required: ['path', 'name'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, verdict: { type: 'string', enum: VERDICTS }, patients: { type: 'array', items: PATIENT_SCHEMA } },
      required: ['name', 'verdict', 'patients'],
    },
    annotations: { title: 'Autopsy of one package', ...READ_ONLY, openWorldHint: true },
  },
  {
    name: 'explain_finding',
    title: 'Explain a finding code',
    description: 'Explain a Dependency Guard finding code (e.g. FILE_MODIFIED): which organ reports it, how severe it is, what it means and what to do about it.',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'Finding code, e.g. FILE_MODIFIED or INSTALL_SCRIPT_ADDED' } },
      required: ['code'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { code: { type: 'string' }, organ: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'warn', 'info'] }, meaning: { type: 'string' }, remedy: { type: 'string' } },
      required: ['code', 'organ', 'severity', 'meaning', 'remedy'],
    },
    annotations: { title: 'Explain a finding code', ...READ_ONLY, openWorldHint: false },
  },
];

function structured(session: McpSession): boolean {
  return (session.protocolVersion ?? SUPPORTED_PROTOCOL_VERSIONS[0] ?? '') >= STRUCTURED_SINCE;
}

export function toolList(session: McpSession): object[] {
  const withOutput = structured(session);
  return TOOLS.map(({ outputSchema, ...tool }) => (withOutput ? { ...tool, outputSchema } : tool));
}

// ───────────────────────────── arguments ─────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const EXPECTED: Record<string, string> = { array: 'an array of non-empty package names', string: 'a non-empty string', boolean: 'a boolean (true or false)' };

/**
 * Checks `args` against the tool's input schema (types, required, no extras).
 * Returns the arguments, or a message the model can act on: invalid arguments
 * are a tool error (isError), not a protocol error (SEP-1303).
 */
function checkArguments(tool: ToolDefinition, args: unknown): Record<string, unknown> | string {
  const schema = tool.inputSchema as { properties: Record<string, { type: string; description?: string }>; required: string[] };
  const accepted = `${tool.name} takes: ${Object.keys(schema.properties)
    .map((k) => (schema.required.includes(k) ? k : `${k}?`))
    .join(', ')}.`;
  if (args === undefined) args = {};
  if (!isRecord(args)) return `${tool.name}: arguments must be an object. ${accepted}`;
  for (const key of Object.keys(args)) {
    if (!(key in schema.properties)) return `${tool.name}: unknown argument "${key}". ${accepted}`;
  }
  for (const key of schema.required) {
    if (args[key] === undefined) return `${tool.name}: missing required argument "${key}" (${schema.properties[key]?.description ?? EXPECTED[schema.properties[key]?.type ?? ''] ?? key}).`;
  }
  for (const [key, spec] of Object.entries(schema.properties)) {
    const value = args[key];
    if (value === undefined) continue;
    const ok =
      spec.type === 'array'
        ? Array.isArray(value) && value.every((v) => typeof v === 'string' && v.trim() !== '')
        : spec.type === 'string'
          ? typeof value === 'string' && value.trim() !== ''
          : typeof value === spec.type;
    if (!ok) return `${tool.name}: "${key}" must be ${EXPECTED[spec.type] ?? spec.type}, got ${JSON.stringify(value) ?? String(value)}.`;
  }
  return args;
}

// ───────────────────────────── tools ─────────────────────────────

interface ToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: object;
  isError?: boolean;
}

function textResult(text: string, data: object, session: McpSession): ToolResult {
  return structured(session) ? { content: [{ type: 'text', text }], structuredContent: data } : { content: [{ type: 'text', text }] };
}

function toolError(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

const PLAIN = { style: createStyle(false) };
/** The plain report, worded for an agent: no rule, no CLI flags. */
const AGENT = { ...PLAIN, agent: true };

/** The project directory a `path` argument means: a lockfile's directory, or the nearest parent with a lockfile. */
function projectDir(args: Record<string, unknown>, deps: HandlerDeps): { dir: string; note: string } {
  const located = (deps.locate ?? locateProject)(path.resolve(deps.cwd ?? process.cwd(), args['path'] as string));
  return { dir: located.dir, note: located.requested === undefined ? '' : `No lockfile in ${located.requested}; this is the autopsy of the project at ${located.dir}.\n\n` };
}

async function autopsyProject(args: Record<string, unknown>, deps: HandlerDeps): Promise<ToolResult> {
  const { dir, note } = projectDir(args, deps);
  const options: ScanOptions = { dir, offline: args['offline'] === true, strict: args['strict'] === true };
  const only = Array.isArray(args['only']) ? (args['only'] as string[]).map((n) => n.trim()) : [];
  if (only.length > 0) options.only = only;
  const scanned = await (deps.scan ?? scan)(options);
  const refusal = (only.length > 0 ? onlyError(scanned, only, 'only') : undefined) ?? emptyScanError(scanned);
  if (refusal !== undefined) throw new GateError(`${refusal}. Nothing was examined, so this is not a pass.`);
  const result = gateResult(scanned);
  deps.log?.(`autopsy_project ${result.root}: ${result.verdict}`);
  return textResult(
    `${note}${formatReport(result, AGENT)}`,
    {
      verdict: result.verdict,
      summary: result.summary,
      root: result.root,
      offline: result.offline,
      patients: result.patients.filter((p) => p.verdict !== 'ALIVE' || isScarred(p)),
    },
    deps.session,
  );
}

async function autopsyPackage(args: Record<string, unknown>, deps: HandlerDeps): Promise<ToolResult> {
  const name = (args['name'] as string).trim();
  const { dir, note } = projectDir(args, deps);
  const result = await (deps.scan ?? scan)({ dir, offline: args['offline'] === true, only: [name] });
  deps.log?.(`autopsy_package ${name} in ${result.root}: ${result.verdict}`);
  if (result.patients.length === 0) {
    const absent = result.absent.filter((a) => a.name === name);
    const why = absent.length > 0 ? ` The lockfile records it at ${absent.map((a) => `${a.id} (${a.reason})`).join(', ')}, but nothing is installed there.` : ' The lockfile does not record it either.';
    return toolError(`${name} is not installed in ${result.root}.${why}`);
  }
  const text = result.patients.map((p) => formatBlock(p, { ...PLAIN, verbose: true })).join('\n\n');
  return textResult(`${note}${text}\n\nVERDICT ${result.verdict} for ${name} (${result.patients.length} install path${result.patients.length === 1 ? '' : 's'})\n`, { name, verdict: result.verdict, patients: result.patients }, deps.session);
}

function explainFinding(args: Record<string, unknown>, deps: HandlerDeps): ToolResult {
  const code = (args['code'] as string).trim().toUpperCase();
  const entry = CATALOGUE[code];
  if (!entry) return toolError(`Unknown finding code "${args['code'] as string}". Known codes: ${FINDING_CODES.join(', ')}.`);
  const text = `${code} (${entry.severity}, reported by ${entry.organ})\n\nMeaning: ${entry.meaning}\n\nWhat to do: ${entry.remedy}\n`;
  return textResult(text, { code, organ: entry.organ, severity: entry.severity, meaning: entry.meaning, remedy: entry.remedy }, deps.session);
}

async function callTool(params: unknown, deps: HandlerDeps): Promise<ToolResult> {
  if (!isRecord(params) || typeof params['name'] !== 'string') throw new InvalidParams('tools/call needs {"name": string, "arguments"?: object}');
  const tool = TOOLS.find((t) => t.name === params['name']);
  if (!tool) throw new InvalidParams(`Unknown tool "${params['name']}". Tools: ${TOOLS.map((t) => t.name).join(', ')}`);
  const args = checkArguments(tool, params['arguments']);
  if (typeof args === 'string') return toolError(args);
  try {
    if (tool.name === 'autopsy_project') return await autopsyProject(args, deps);
    if (tool.name === 'autopsy_package') return await autopsyPackage(args, deps);
    return explainFinding(args, deps);
  } catch (error) {
    // Req 2.4: a failing tool is a result the model can read, not a protocol error.
    const message = error instanceof Error ? error.message : String(error);
    deps.log?.(`${tool.name} failed: ${message}`);
    return toolError(error instanceof LedgerError || error instanceof GateError ? message : `${tool.name} failed: ${message}`);
  }
}

// ───────────────────────────── JSON-RPC ─────────────────────────────

function errorResponse(id: Id, code: number, message: string): object {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function isId(value: unknown): value is Id {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) || value === null;
}

/** Agrees on the client's protocol version if we speak it, else offers our newest. */
export function negotiate(requested: unknown): string {
  return typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : (SUPPORTED_PROTOCOL_VERSIONS[0] as string);
}

async function dispatch(method: string, params: unknown, deps: HandlerDeps): Promise<object> {
  switch (method) {
    case 'initialize': {
      if (params !== undefined && !isRecord(params)) throw new InvalidParams('initialize params must be an object');
      const protocolVersion = negotiate(params?.['protocolVersion']);
      deps.session.protocolVersion = protocolVersion;
      return {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'dependency-guard', title: 'Dependency Guard', version: deps.version ?? VERSION },
        instructions:
          'Dependency Guard verifies that installed npm packages still match what was published. Call autopsy_project before trusting or running a project\'s dependencies; any MONSTER verdict means node_modules was tampered with after installation. Use explain_finding for a finding code.',
      };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: toolList(deps.session) };
    case 'tools/call':
      return callTool(params, deps);
    default:
      throw Object.assign(new Error(`Method not found: ${method}`), { rpcCode: ERROR.METHOD_NOT_FOUND });
  }
}

async function handleOne(msg: unknown, deps: HandlerDeps): Promise<object | undefined> {
  if (!isRecord(msg)) return errorResponse(null, ERROR.INVALID_REQUEST, 'Invalid Request: expected a JSON-RPC 2.0 object');
  const hasId = 'id' in msg;
  const id: Id = hasId && isId(msg['id']) ? msg['id'] : null;
  if (typeof msg['method'] !== 'string') {
    // A response to a request we never sent: nothing to answer.
    if (hasId && ('result' in msg || 'error' in msg)) return undefined;
    return errorResponse(id, ERROR.INVALID_REQUEST, 'Invalid Request: "method" must be a string');
  }
  if (msg['jsonrpc'] !== '2.0') return hasId ? errorResponse(id, ERROR.INVALID_REQUEST, 'Invalid Request: "jsonrpc" must be "2.0"') : undefined;
  if (hasId && !isId(msg['id'])) return errorResponse(null, ERROR.INVALID_REQUEST, 'Invalid Request: "id" must be a string or a number');
  if (!hasId) return undefined; // Notifications (initialized, cancelled, …) need no answer.
  try {
    return { jsonrpc: '2.0', id, result: await dispatch(msg['method'], msg['params'], deps) };
  } catch (error) {
    if (error instanceof InvalidParams) return errorResponse(id, ERROR.INVALID_PARAMS, `Invalid params: ${error.message}`);
    const rpcCode = (error as { rpcCode?: number }).rpcCode;
    const message = error instanceof Error ? error.message : String(error);
    if (rpcCode !== undefined) return errorResponse(id, rpcCode, message);
    deps.log?.(`internal error in ${msg['method']}: ${message}`);
    return errorResponse(id, ERROR.INTERNAL, `Internal error: ${message}`);
  }
}

/** One parsed JSON-RPC message (or batch) → its response, or undefined when none is due. Never rejects. */
export async function handleMessage(msg: unknown, deps: HandlerDeps): Promise<object | undefined> {
  if (Array.isArray(msg)) {
    if (msg.length === 0) return errorResponse(null, ERROR.INVALID_REQUEST, 'Invalid Request: empty batch');
    const answers = (await Promise.all(msg.map((m) => handleOne(m, deps)))).filter((a): a is object => a !== undefined);
    return answers.length > 0 ? answers : undefined;
  }
  return handleOne(msg, deps);
}

/** Serves MCP on a line-framed stream until the input ends and every in-flight request is answered. */
export function startMcpServer(io: McpIo, deps: McpDeps = {}): { closed: Promise<void> } {
  const handlerDeps: HandlerDeps = { ...deps, log: deps.log ?? io.log, session: {} };
  const inFlight = new Set<Promise<void>>();
  let buffered = '';

  const send = (message: object): void => {
    try {
      io.output.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      io.log?.(`could not write a response: ${(error as Error).message}`);
    }
  };

  const onLine = (raw: string): void => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.trim() === '') return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      send(errorResponse(null, ERROR.PARSE, 'Parse error: each line must be one JSON-RPC message'));
      return;
    }
    const task = handleMessage(msg, handlerDeps).then((answer) => {
      if (answer !== undefined) send(answer);
    });
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  };

  const closed = new Promise<void>((resolve) => {
    const finish = (): void => {
      if (buffered !== '') onLine(buffered);
      buffered = '';
      void Promise.allSettled([...inFlight]).then(() => resolve());
    };
    io.input.setEncoding?.('utf8');
    io.input.on('data', (chunk: string | Buffer) => {
      buffered += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      let at: number;
      while ((at = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        onLine(line);
      }
    });
    io.input.once('end', finish);
    io.input.once('error', (error: Error) => {
      io.log?.(`input error: ${error.message}`);
      finish();
    });
  });
  io.log?.(`Dependency Guard ${deps.version ?? VERSION} MCP server ready on stdio`);
  return { closed };
}
