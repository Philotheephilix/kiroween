import { PassThrough } from 'node:stream';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { startMcpServer } from '../../src/mcp.js';
import type { ScanOptions, ScanResult } from '../../src/types.js';

/** Feature: mcp-server. The server runs over in-memory streams with a fake scan. */

async function fakeScan(o: ScanOptions): Promise<ScanResult> {
  return {
    tool: { name: 'dependency-guard', version: '0.1.0' },
    root: o.dir,
    lockfile: `${o.dir}/package-lock.json`,
    lockfileVersion: 3,
    offline: o.offline === true,
    verdict: 'ALIVE',
    summary: { examined: 0, alive: 0, monster: 0, unknown: 0, durationMs: 0 },
    patients: [],
    absent: [],
  };
}

/** Feeds `input` to a server and returns every line it wrote, once it has closed. */
async function serve(input: string): Promise<string[]> {
  const stream = new PassThrough();
  const out: string[] = [];
  const server = startMcpServer({ input: stream, output: { write: (c) => (out.push(c), true) } }, { scan: fakeScan, cwd: '/work', locate: (dir) => ({ dir }) });
  stream.end(input);
  await server.closed;
  return out.join('').split('\n').slice(0, -1);
}

const methodCall = fc.oneof(
  fc.constant({ method: 'ping' }),
  fc.constant({ method: 'tools/list' }),
  fc.record({ method: fc.constant('initialize'), params: fc.record({ protocolVersion: fc.oneof(fc.constantFrom('2025-11-25', '2025-06-18', '2024-11-05'), fc.string()) }) }),
  fc.record({ method: fc.constant('tools/call'), params: fc.record({ name: fc.constantFrom('explain_finding', 'autopsy_project', 'autopsy_package', 'nope'), arguments: fc.anything() }) }),
  fc.record({ method: fc.string(), params: fc.anything() }),
);

/** A request with id `id`, valid or not, or a notification (no id). */
const message = fc.record({
  call: methodCall,
  kind: fc.constantFrom('request', 'request', 'request', 'bad-version', 'bad-method', 'notification'),
});

function render(m: { call: { method: string; params?: unknown }; kind: string }, id: number | string): { line: string; expectsAnswer: boolean } {
  const base: Record<string, unknown> = { jsonrpc: '2.0', ...m.call };
  if (m.kind === 'notification') return { line: JSON.stringify(base), expectsAnswer: false };
  if (m.kind === 'bad-version') base['jsonrpc'] = '1.0';
  if (m.kind === 'bad-method') base['method'] = 42;
  return { line: JSON.stringify({ ...base, id }), expectsAnswer: true };
}

function isResponse(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const id = r['id'];
  const idOk = typeof id === 'string' || typeof id === 'number' || id === null;
  return r['jsonrpc'] === '2.0' && idOk && ('result' in r) !== ('error' in r);
}

describe('Feature: mcp-server properties', () => {
  // Feature: mcp-server, Property 1: One response per request
  // Validates: Requirements 1.1, 1.3
  it('Property 1: exactly one response per request id, none for notifications', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(message, { maxLength: 25 }), async (messages) => {
        const rendered = messages.map((m, i) => render(m, i % 2 === 0 ? i : `req-${i}`));
        const lines = await serve(rendered.map((r) => r.line).join('\n'));
        const ids = lines.map((l) => (JSON.parse(l) as { id: unknown }).id);
        const expected = rendered.flatMap((r, i) => (r.expectsAnswer ? [i % 2 === 0 ? i : `req-${i}`] : []));
        expect([...ids].sort()).toEqual([...expected].sort());
      }),
      { numRuns: 60 },
    );
  });

  // Feature: mcp-server, Property 2: stdout stays clean
  // Validates: Requirements 1.1
  it('Property 2: every output line is a JSON-RPC 2.0 response, whatever comes in', async () => {
    const line = fc.oneof(
      fc.string().map((s) => s.replace(/\n/g, ' ')),
      fc.json().map((s) => s.replace(/\n/g, ' ')),
      fc.record({ jsonrpc: fc.constant('2.0'), id: fc.oneof(fc.nat(), fc.string(), fc.constant(null)), method: fc.oneof(fc.constantFrom('ping', 'tools/list', 'tools/call', 'initialize'), fc.string()), params: fc.anything() }).map((m) => JSON.stringify(m)),
      fc.array(fc.record({ jsonrpc: fc.constant('2.0'), id: fc.nat(), method: fc.constant('ping') }), { maxLength: 3 }).map((b) => JSON.stringify(b)),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(line, { maxLength: 20 }), async (input) => {
        for (const out of await serve(input.join('\n'))) {
          const parsed: unknown = JSON.parse(out);
          if (Array.isArray(parsed)) {
            expect(parsed.length).toBeGreaterThan(0);
            for (const item of parsed) expect(isResponse(item)).toBe(true);
          } else {
            expect(isResponse(parsed)).toBe(true);
          }
        }
      }),
      { numRuns: 80 },
    );
  });
});
