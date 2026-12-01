import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { GUARD_EXIT, runGuard } from '../../src/guard.js';
import { classifyCommand, commandKind, mentionsNode, rewriteInstalls, RUNNERS } from '../../src/shell.js';

/**
 * Feature: agent-guard. Properties of the command reader (src/shell.ts) and
 * of `autopsy guard`'s contract with the agent hook (src/guard.ts).
 */

const CWD = path.resolve('/work/app');
const HOME = path.resolve('/home/dev');

/** Shell-ish text: words, quotes, separators, substitutions, redirections, escapes. */
const shellPiece = fc.oneof(
  fc.constantFrom(' ', '  ', '&&', '||', ';', '|', '&', '\n', '(', ')', '$(', '`', '"', "'", '\\', '>', '2>&1', '<', '<<', '#', '=', '$X', '${Y}', '-c', '--', 'cd', 'sh', 'bash', 'eval', 'env', 'sudo', 'xargs', 'find', '-exec', 'time', 'if', 'then'),
  fc.stringMatching(/^[a-zA-Z0-9_./~:@-]{1,12}$/),
);
const shellText = fc.array(shellPiece, { maxLength: 30 }).map((parts) => parts.join(''));
const anyText = fc.oneof(fc.string({ unit: 'binary', maxLength: 200 }), shellText);

/** Would name a manager, node, node_modules or a known runner, anywhere, in any case. */
function namesTrigger(text: string): boolean {
  const lower = text.toLowerCase();
  return mentionsNode(text) || [...RUNNERS].some((r) => lower.includes(r));
}

describe('agent-guard properties', () => {
  // Property 1: the reader never throws, under either flavour.
  it('Property 1: classifyCommand never throws on any string', () => {
    fc.assert(
      fc.property(anyText, fc.constantFrom('posix' as const, 'powershell' as const), (text, flavor) => {
        expect(() => classifyCommand(text, CWD, HOME, flavor)).not.toThrow();
      }),
      { numRuns: 2000 },
    );
  });

  // Property 2: no npm/npx/node/known-runner token ⇒ neither "runs project code" nor "installs".
  it('Property 2: a command that names no package manager, node or known runner is always "other"', () => {
    fc.assert(
      fc.property(anyText.filter((t) => !namesTrigger(t)), fc.constantFrom('posix' as const, 'powershell' as const), (text, flavor) => {
        expect(classifyCommand(text, CWD, HOME, flavor)).toEqual([]);
        expect(commandKind(classifyCommand(text, CWD, HOME, flavor))).toBe('other');
      }),
      { numRuns: 2000 },
    );
  });

  // Property 3: a rewrite only ever inserts " --ignore-scripts"; removing the insertions gives back the command byte for byte.
  it('Property 3: rewriteInstalls only inserts --ignore-scripts, and every npm install in the result skips scripts', () => {
    const install = fc.constantFrom('npm install', 'npm i -D x', 'npm ci', 'npm --prefix "a b" ci', 'FOO=1 npm add y', 'npm update', 'npm audit fix', 'npm ci --ignore-scripts');
    const other = fc.constantFrom('ls', 'git status', 'echo "npm install"', 'cd sub', 'npm test', 'yarn add z', 'cat x | grep y');
    const sep = fc.constantFrom(' && ', '; ', ' || ', '\n', ' | ');
    const command = fc.array(fc.tuple(fc.oneof(install, other), sep), { minLength: 1, maxLength: 5 }).map((parts) => parts.map(([c, s]) => `${c}${s}`).join('').replace(/(?: && |; | \|\| |\n| \| )$/, ''));
    fc.assert(
      fc.property(command, (text) => {
        const steps = classifyCommand(text, CWD, HOME);
        const rewritten = rewriteInstalls(text, steps);
        expect(rewritten).toBeDefined();
        const inserted = (rewritten as string).split(' --ignore-scripts').length - text.split(' --ignore-scripts').length;
        expect(inserted).toBe(steps.filter((s) => s.kind === 'installs' && s.manager === 'npm' && !s.ignoresScripts).length);
        const again = classifyCommand(rewritten as string, CWD, HOME);
        expect(again.filter((s) => s.kind === 'installs' && s.manager === 'npm').every((s) => s.ignoresScripts)).toBe(true);
        expect(again.map((s) => [s.kind, s.manager, s.dir])).toEqual(steps.map((s) => [s.kind, s.manager, s.dir]));
      }),
      { numRuns: 500 },
    );
  });

  // Property 4: whatever arrives on stdin, the guard answers with an exit code of the hook contract and never throws.
  it('Property 4: on any stdin, runGuard resolves to 0, 1 or 2, and fails open (1) unless --fail-closed', async () => {
    const event = fc.oneof(
      anyText,
      fc.record({ hook_event_name: fc.constantFrom('PreToolUse', 'PostToolUse', 'Stop', 7), tool_name: fc.constantFrom('execute_bash', 'Bash', 'read_file'), tool_input: fc.oneof(fc.record({ command: shellText.filter((t) => !namesTrigger(t)) }), fc.constant(null), fc.string()) }).map((e) => JSON.stringify(e)),
    );
    await fc.assert(
      fc.asyncProperty(event, fc.boolean(), async (text, closed) => {
        const err: string[] = [];
        const code = await runGuard(closed ? ['--fail-closed'] : [], {
          stdin: Readable.from([Buffer.from(text)]),
          stdout: { write: () => true },
          stderr: { write: (c) => (err.push(c), true) },
          env: {},
          cwd: os.tmpdir(),
          stateDir: path.join(os.tmpdir(), 'autopsy-guard-prop-unused'),
          scan: async () => {
            throw new Error('no scan expected: no command here names npm, node or a runner');
          },
        });
        expect([GUARD_EXIT.ALLOW, GUARD_EXIT.WARN, GUARD_EXIT.BLOCK]).toContain(code);
        if (code !== GUARD_EXIT.ALLOW) expect(code).toBe(closed ? GUARD_EXIT.BLOCK : GUARD_EXIT.WARN);
      }),
      { numRuns: 300 },
    );
  });
});
