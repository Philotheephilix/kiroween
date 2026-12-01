import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { GUARD_EXIT, runGuard, runShimCheck } from '../../src/guard.js';
import { classifyCommand, commandKind, mentionsNode, rewriteInstalls, RUNNERS } from '../../src/shell.js';
import { SHIM_TOOLS, shimPathLine, shimScript, withShimPath } from '../../src/shim.js';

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

  // Property 5: whatever bytes a baked path holds, the shim gives the shell back exactly that path.
  it('Property 5: every value baked into a shim reads back byte for byte in sh', () => {
    const pathText = fc.string({ minLength: 1, maxLength: 40 }).filter((t) => !/[\0\n\r:]/.test(t)).map((t) => `/${t}`);
    fc.assert(
      fc.property(pathText, pathText, pathText, fc.constantFrom(...SHIM_TOOLS), (dir, node, cli, tool) => {
        const text = shimScript({ tool, dir, node, cli });
        const assignments = text.split('\n').filter((l) => /^autopsy_(tool|dir|node|cli)=/.test(l)).join('\n');
        const out = execFileSync('/bin/sh', ['-c', `${assignments}\nprintf '%s\\0' "$autopsy_tool" "$autopsy_dir" "$autopsy_node" "$autopsy_cli"`], { encoding: 'utf8' });
        expect(out.split('\0').slice(0, 4)).toEqual([tool, dir, node, cli]);
      }),
      { numRuns: 60 },
    );
  });

  // Property 8: heredoc bodies are data: the rewrite and the shim prefix never change a byte of one, and a quoted body is never read.
  it('Property 8: rewriteInstalls and withShimPath never change a byte inside a heredoc body', () => {
    const install = fc.constantFrom('npm install', 'npm i -D x', 'npm ci', 'FOO=1 npm add y', 'npm audit fix', 'ls', 'git status', 'npm test');
    const bodyLine = fc.oneof(
      fc.constantFrom('npm install x', 'npm ci', 'node x.js', 'npm test', 'cd /elsewhere', "it's", ')', '(', '"', '$HOME', ' EOF', 'EOF2', '\tnpm i', '#', '<<X', '&& npm ci'),
      shellText.map((t) => t.replace(/\n/g, ' ')),
    );
    const heredoc = fc.record({
      op: fc.constantFrom('<<', '<<-', '<< '),
      quote: fc.constantFrom(['', ''], ["'", "'"], ['"', '"'], ['\\', '']),
      word: fc.constantFrom('EOF', 'PY', 'END_OF_FILE'),
      writer: fc.constantFrom('cat > /tmp/x.sh', 'tee out.txt', 'python3 -', 'cat'),
      lines: fc.array(bodyLine, { maxLength: 6 }),
      after: fc.constantFrom('', ' && npm ci', ' && npm test', ' | grep x'),
    });
    const part = fc.oneof(install.map((c) => ({ text: c, body: undefined as undefined | { at: number; text: string; quoted: boolean } })), heredoc);
    fc.assert(
      fc.property(fc.array(part, { minLength: 1, maxLength: 5 }), fc.boolean(), (parts, emptyBodies) => {
        let text = '';
        const bodies: { at: number; text: string; quoted: boolean }[] = [];
        for (const p of parts) {
          if ('text' in p) {
            text += `${p.text}\n`;
            continue;
          }
          const lines = p.lines.filter((l) => l.replace(p.op === '<<-' ? /^\t+/ : /^$/, '') !== p.word);
          const body = emptyBodies ? '' : lines.map((l) => `${l}\n`).join('');
          text += `${p.writer} ${p.op}${p.quote[0]}${p.word}${p.quote[1]}${p.after}\n`;
          bodies.push({ at: text.length, text: body, quoted: p.quote[0] !== '' });
          text += `${body}${p.word}\n`;
        }
        const steps = classifyCommand(text, CWD, HOME);
        const rewritten = rewriteInstalls(text, steps);
        for (const s of steps) if (s.insertAt !== undefined) expect(bodies.some((b) => s.insertAt as number >= b.at && (s.insertAt as number) <= b.at + b.text.length)).toBe(false);
        if (rewritten !== undefined) {
          const final = withShimPath(rewritten, '/home/dev/.autopsy/shims') as string;
          for (const b of bodies) {
            const shift = steps.filter((s) => s.insertAt !== undefined && s.insertAt < b.at && !s.ignoresScripts && s.kind === 'installs' && s.manager === 'npm').length * ' --ignore-scripts'.length;
            expect(rewritten.slice(b.at + shift, b.at + shift + b.text.length)).toBe(b.text);
            expect(final.endsWith(rewritten)).toBe(true);
          }
        }
        // A quoted body is never read: the same command with every quoted body emptied has the same steps.
        let blank = text;
        for (const b of [...bodies].reverse()) if (b.quoted) blank = blank.slice(0, b.at) + blank.slice(b.at + b.text.length);
        const strip = (all: ReturnType<typeof classifyCommand>) => all.map((s) => [s.kind, s.manager, s.dir, s.ignoresScripts]);
        if (bodies.every((b) => b.quoted)) expect(strip(classifyCommand(blank, CWD, HOME))).toEqual(strip(steps));
      }),
      { numRuns: 1000 },
    );
  });

  // Property 6: the PATH prefix is idempotent and invisible to the command reader.
  it('Property 6: withShimPath is idempotent and leaves the steps of any command as they were', () => {
    const plainDir = fc.stringMatching(/^\/[a-zA-Z0-9_.~ -]{1,30}$/);
    fc.assert(
      fc.property(plainDir, shellText, (dir, text) => {
        const once = withShimPath(text, dir) as string;
        expect(once).toBeDefined();
        expect(withShimPath(once, dir)).toBe(once);
        expect(once.startsWith(`${shimPathLine(dir) as string}; `)).toBe(true);
        const shift = once.length - text.length;
        const strip = (steps: ReturnType<typeof classifyCommand>) => steps.map((s) => [s.kind, s.manager, s.dir, s.ignoresScripts, s.insertAt === undefined ? undefined : s.insertAt]);
        expect(strip(classifyCommand(once, CWD, HOME))).toEqual(strip(classifyCommand(text, CWD, HOME)).map(([k, m, d, i, at]) => [k, m, d, i, at === undefined ? undefined : (at as number) + shift]));
      }),
      { numRuns: 1000 },
    );
  });

  // Property 7: a shim refuses a tool only on a MONSTER; the check never answers 2 for anything else.
  it('Property 7: on any arguments, autopsy shim check resolves to 0 or 1 unless a scan found a MONSTER', async () => {
    const argv = fc.array(fc.oneof(fc.constantFrom('--cwd', '--tool', '--', 'node', 'npm', 'npx', 'test', '-e', 'install', '--prefix', '/', os.tmpdir(), '--offline', '--strict'), fc.string({ maxLength: 8 })), { maxLength: 10 });
    await fc.assert(
      fc.asyncProperty(argv, async (args) => {
        const code = await runShimCheck(args, {
          stdout: { write: () => true },
          stderr: { write: () => true },
          env: {},
          cwd: os.tmpdir(),
          stateDir: path.join(os.tmpdir(), 'autopsy-guard-prop-unused'),
          scan: async () => {
            throw new Error('a scan that fails is never a MONSTER');
          },
        });
        expect([0, 1]).toContain(code);
      }),
      { numRuns: 300 },
    );
  });
});
