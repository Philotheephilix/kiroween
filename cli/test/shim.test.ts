import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cachePathFor } from '../src/cache.js';
import { main } from '../src/cli.js';
import { classifyCommand } from '../src/shell.js';
import { ensureShims, removeShims, runShim, SHIM_EXIT_BLOCK, SHIM_MARK, shimPathLine, shimScript, shimState, withShimPath, withoutShimPath } from '../src/shim.js';
import { parseSri, sriOf } from '../src/sri.js';
import { buildTgz, makeTempDir, removeDir, writeTree } from './helpers/tarballs.js';

/**
 * .kiro/specs/agent-guard, Requirement 8: the runtime shims. The scripts are
 * generated, then run for real by /bin/sh in temp folders, with fake "real"
 * tools later on PATH and a stand-in for `autopsy shim check` run by the real
 * node (it logs each call and answers as told). The last block runs the
 * whole chain on the built CLI (dist/cli.js), when it is built. No network.
 */

const CLI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_CLI = path.join(CLI_DIR, 'dist/cli.js');
const HAS = (bin: string): boolean => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0;

let work: string;

beforeEach(async () => {
  // Resolve symlinks (macOS /var → /private/var) so paths match $PWD inside
  // spawned /bin/sh processes, where the kernel resolves cwd through symlinks.
  work = realpathSync(await makeTempDir('autopsy-shimtest-'));
});

afterEach(async () => {
  await removeDir(work);
});

function writeExec(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o755 });
}

/** A fake "real" tool: says who it is, its arguments and what the shim told it. */
function fakeTool(dir: string, tool: string, extra = ''): void {
  writeExec(path.join(dir, tool), `#!/bin/sh\necho "REAL ${tool} $* verified=\${AUTOPSY_SHIM_VERIFIED-unset}"\n${extra}`);
}

/** Stands in for dist/cli.js: logs `shim check …` and answers with STUB_CODE, printing STUB_ROOT (else nothing). */
function stubCheck(file: string): void {
  writeFileSync(
    file,
    `const fs = require('node:fs');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ argv: process.argv.slice(2), bypass: process.env.AUTOPSY_SHIM_BYPASS ?? null, nodeOptions: process.env.NODE_OPTIONS ?? null }) + '\\n');
if (process.env.STUB_ROOT) process.stdout.write(process.env.STUB_ROOT + '\\n');
if (process.env.STUB_SAY) process.stderr.write(process.env.STUB_SAY + '\\n');
process.exit(Number(process.env.STUB_CODE ?? 0));
`,
  );
}

interface Lab {
  shims: string;
  bin: string;
  project: string;
  log: string;
  cli: string;
}

/** Shims baked with the real node and the stub check; fake node and npm in bin/; an npm project with node_modules. */
function lab(shimsName = 'shims'): Lab {
  const shims = path.join(work, shimsName);
  const bin = path.join(work, 'bin');
  const project = path.join(work, 'project');
  const log = path.join(work, 'check.log');
  const cli = path.join(work, 'stub-cli.cjs');
  fakeTool(bin, 'node');
  fakeTool(bin, 'npm');
  stubCheck(cli);
  mkdirSync(path.join(project, 'node_modules'), { recursive: true });
  writeFileSync(path.join(project, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}');
  ensureShims({ dir: shims, node: process.execPath, cli, pathEnv: bin });
  return { shims, bin, project, log, cli };
}

interface Ran {
  status: number | null;
  out: string;
  err: string;
  checks: { argv: string[]; bypass: string | null; nodeOptions: string | null }[];
}

/** Runs a command line in /bin/sh with the shims first on PATH. */
function run(l: Lab, command: string, opts: { cwd?: string; env?: Record<string, string> } = {}): Ran {
  const r = spawnSync('/bin/sh', ['-c', command], {
    cwd: opts.cwd ?? l.project,
    env: { PATH: `${l.shims}:${l.bin}:/usr/bin:/bin`, STUB_LOG: l.log, HOME: work, ...opts.env },
    encoding: 'utf8',
  });
  const checks = existsSync(l.log) ? readFileSync(l.log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Ran['checks'][number]) : [];
  writeFileSync(l.log, '');
  return { status: r.status, out: r.stdout, err: r.stderr, checks };
}

describe('shim scripts: generation', () => {
  const odd = { tool: 'node', dir: "/home/a b/it's $HOME `x`/shims", node: '/opt/no de/bin/node', cli: "/srv/au'topsy/dist/cli.js" };

  it('are POSIX sh that dash, bash and sh -n accept, and quote every baked path', () => {
    const text = shimScript(odd);
    expect(text.startsWith('#!/bin/sh\n')).toBe(true);
    expect(text.split('\n')[1]).toMatch(new RegExp(`^${SHIM_MARK} \\(node\\)`));
    expect(text).toContain(`autopsy_dir='/home/a b/it'\\''s $HOME \`x\`/shims'`);
    expect(text).toContain(`autopsy_cli='/srv/au'\\''topsy/dist/cli.js'`);
    const file = path.join(work, 'node');
    writeExec(file, text);
    for (const shell of ['sh', 'dash', 'bash'].filter(HAS)) expect(spawnSync(shell, ['-n', file]).status, shell).toBe(0);
    // No bashisms: nothing a strict POSIX shell would reject.
    expect(text).not.toMatch(/\[\[|\bfunction\b|\blocal\b|\$\{[^}]*\/\/|<<<|\bsource\b/);
  });

  it('run for real from a folder whose path holds spaces, quotes, $ and backticks', () => {
    const weird = path.join(work, "we ird's $X `y`");
    const bin = path.join(work, 'bin');
    fakeTool(bin, 'node');
    mkdirSync(weird);
    stubCheck(path.join(weird, 'cli.cjs'));
    const project = path.join(work, 'p');
    mkdirSync(path.join(project, 'node_modules'), { recursive: true });
    writeFileSync(path.join(project, 'package-lock.json'), '{}');
    const shims = path.join(weird, 'shims');
    ensureShims({ dir: shims, node: process.execPath, cli: path.join(weird, 'cli.cjs'), pathEnv: bin });
    const l: Lab = { shims, bin, project, log: path.join(work, 'log'), cli: path.join(weird, 'cli.cjs') };
    const r = run(l, `node "a b" 'c"d'`, { env: { STUB_ROOT: project } });
    expect(r.status).toBe(0);
    expect(r.out).toBe(`REAL node a b c"d verified=${project}\n`);
    expect(r.checks).toHaveLength(1);
  });

  it('put the folder first on PATH with one idempotent line, for plain paths only', () => {
    expect(shimPathLine('/home/me/.autopsy/shims')).toBe('export PATH="/home/me/.autopsy/shims:${PATH#/home/me/.autopsy/shims:}"');
    expect(shimPathLine('/home/me/.autopsy/shims/')).toBe(shimPathLine('/home/me/.autopsy/shims'));
    expect(shimPathLine('/x/$(rm -rf ~)')).toBeUndefined();
    expect(shimPathLine("/it's")).toBeUndefined();
    expect(shimPathLine('/a"b')).toBeUndefined();
    expect(shimPathLine('relative/dir')).toBeUndefined();
    const line = shimPathLine('/tmp/with space/shims') as string;
    for (const shell of ['sh', 'dash', 'bash'].filter(HAS)) {
      const out = execFileSync(shell, ['-c', `PATH=/usr/bin:/bin; ${line}; ${line}; ${line}; printf %s "$PATH"`], { encoding: 'utf8' });
      expect(out, shell).toBe('/tmp/with space/shims:/usr/bin:/bin');
    }
  });

  it('prefix a command idempotently, harmlessly for commands that never run node, and invisibly to the guard\'s reader', () => {
    const dir = path.join(work, 'shims');
    const once = withShimPath('ls -la && echo "npm test"', dir) as string;
    expect(withShimPath(once, dir)).toBe(once);
    expect(execFileSync('/bin/sh', ['-c', withShimPath('echo hi; printf %s "${PATH%%:*}"', dir) as string], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })).toBe(`hi\n${dir}`);
    for (const command of ['ls', 'npm test', 'cd sub && npx vitest', 'npm install lodash', 'make test']) {
      expect(classifyCommand(withShimPath(command, dir) as string, work, work), command).toEqual(classifyCommand(command, work, work).map((s) => ({ ...s, ...(s.insertAt !== undefined ? { insertAt: s.insertAt + (withShimPath('', dir) as string).length } : {}) })));
    }
  });
});

describe('shim install, status, uninstall', () => {
  it('writes a private 0700 folder with a shim per tool found on PATH (node always), idempotently', () => {
    const bin = path.join(work, 'bin');
    fakeTool(bin, 'npm');
    fakeTool(bin, 'pnpm');
    const dir = path.join(work, 'home/.autopsy/shims');
    const first = ensureShims({ dir, node: process.execPath, cli: '/x/cli.js', pathEnv: bin });
    expect(first.tools).toEqual(['node', 'npm', 'pnpm']);
    expect(first.written).toEqual(['node', 'npm', 'pnpm']);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(work, 'home/.autopsy')).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir).sort()).toEqual(['.autopsy-shims.json', 'node', 'npm', 'pnpm']);
    expect(ensureShims({ dir, node: process.execPath, cli: '/x/cli.js', pathEnv: bin }).written).toEqual([]);
    // yarn appears on PATH, pnpm goes: the shims follow, so `command -v` keeps its answers.
    fakeTool(bin, 'yarn');
    execFileSync('rm', [path.join(bin, 'pnpm')]);
    const again = ensureShims({ dir, node: process.execPath, cli: '/x/cli.js', pathEnv: bin });
    expect(again).toMatchObject({ tools: ['node', 'npm', 'yarn'], written: ['yarn'], removed: ['pnpm'] });
  });

  it('refuses a folder that is a symlink, writable by others, or holds a file that is not a shim', () => {
    const real = path.join(work, 'real');
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, path.join(work, 'link'));
    expect(() => ensureShims({ dir: path.join(work, 'link'), node: process.execPath, cli: '/x', pathEnv: '' })).toThrow(/symbolic link/);
    const open = path.join(work, 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    expect(() => ensureShims({ dir: open, node: process.execPath, cli: '/x', pathEnv: '' })).toThrow(/writable by group or others/);
    const mine = path.join(work, 'mine');
    mkdirSync(mine, { mode: 0o700 });
    writeFileSync(path.join(mine, 'node'), '#!/bin/sh\necho mine\n');
    expect(() => ensureShims({ dir: mine, node: process.execPath, cli: '/x', pathEnv: '' })).toThrow(/not an Autopsy shim/);
    expect(() => ensureShims({ dir: path.join(work, 'a:b'), node: process.execPath, cli: '/x', pathEnv: '' })).toThrow(/colon/);
    expect(() => ensureShims({ dir: 'relative', node: process.execPath, cli: '/x', pathEnv: '' })).toThrow(/absolute/);
  });

  it('uninstalls only what it wrote, and reports where the folder is on PATH', () => {
    const dir = path.join(work, 'shims');
    ensureShims({ dir, node: process.execPath, cli: process.execPath, pathEnv: '' });
    writeFileSync(path.join(dir, 'notes.txt'), 'mine');
    expect(shimState(dir, `${dir}:/usr/bin`).onPath).toEqual({ at: 'first' });
    expect(shimState(dir, `/usr/bin:${dir}`).onPath).toEqual({ at: 'later', after: '/usr/bin' });
    expect(shimState(dir, '/usr/bin')).toMatchObject({ onPath: { at: 'absent' }, installed: ['node'], problems: [] });
    expect(removeShims(dir)).toEqual(['node']);
    expect(readdirSync(dir)).toEqual(['notes.txt']);
    execFileSync('rm', [path.join(dir, 'notes.txt')]);
    ensureShims({ dir, node: process.execPath, cli: process.execPath, pathEnv: '' });
    removeShims(dir);
    expect(existsSync(dir)).toBe(false);
  });

  it('runs as `autopsy shim install|status|uninstall` through main', async () => {
    const out: string[] = [];
    const io = { stdout: { write: (c: string) => (out.push(c), true) }, stderr: { write: () => true }, env: { PATH: '' }, home: work };
    expect(await main(['shim', 'install', '--print-path'], io)).toBe(0);
    expect(out.join('')).toBe(`${shimPathLine(path.join(work, '.autopsy/shims'))}\n`);
    out.length = 0;
    await main(['shim', 'status'], io);
    expect(out.join('')).toContain(`Autopsy shims in ${path.join(work, '.autopsy/shims')}: node`);
    expect(out.join('')).toContain('PATH: not on it');
    expect(await main(['shim', 'uninstall'], io)).toBe(0);
    out.length = 0;
    expect(await main(['shim', 'status'], io)).toBe(1);
    expect(out.join('')).toContain('problem: no shims installed');
    expect(await main(['shim', 'bogus'], io)).toBe(2);
  });
});

describe('shims at run time (/bin/sh, fake real tools, the real node running a stand-in check)', () => {
  it('runs the real tool at once where there is no npm project: cwd /, node -e, npx without node_modules', () => {
    const l = lab();
    for (const [command, cwd] of [['node -e 1', '/'], ['node -e 1', work], ['npm --version', '/']] as const) {
      const r = run(l, command, { cwd });
      expect(r.status, command).toBe(0);
      expect(r.out).toMatch(/^REAL /);
      expect(r.checks, command).toEqual([]);
    }
    mkdirSync(path.join(work, 'no-modules'));
    writeFileSync(path.join(work, 'no-modules/package-lock.json'), '{}');
    expect(run(l, 'node -e 1', { cwd: path.join(work, 'no-modules') }).checks).toEqual([]);
  });

  it('asks the check in a project, with nothing preloaded and the bypass set for the check alone, then runs the tool marked verified', () => {
    const l = lab();
    const r = run(l, `node -e "require('x')"`, { env: { STUB_ROOT: l.project, NODE_OPTIONS: '--require ./evil.js' } });
    expect(r.status).toBe(0);
    expect(r.out).toBe(`REAL node -e require('x') verified=${l.project}\n`);
    expect(r.checks).toEqual([{ argv: ['shim', 'check', '--cwd', l.project, '--tool', 'node', '--', '-e', "require('x')"], bypass: '1', nodeOptions: '' }]);
  });

  it('checks once per command tree: children inherit AUTOPSY_SHIM_VERIFIED for the same project, not for another', () => {
    const l = lab();
    // The real npm runs a script that starts node twice (as npm run does), and once in another project.
    const other = path.join(work, 'other');
    mkdirSync(path.join(other, 'node_modules'), { recursive: true });
    writeFileSync(path.join(other, 'package-lock.json'), '{}');
    fakeTool(l.bin, 'npm', `node child.js\ncd sub 2>/dev/null; node -e 2\ncd "${other}" && node -e 3\n`);
    mkdirSync(path.join(l.project, 'sub'));
    const r = run(l, 'npm test', { env: { STUB_ROOT: l.project } });
    expect(r.status).toBe(0);
    expect(r.checks.map((c) => c.argv.slice(5).join(' '))).toEqual(['npm -- test', 'node -- -e 3']);
    expect(r.out.split('\n').filter(Boolean)).toHaveLength(4);
    expect(run(l, 'node -e 1', { env: { AUTOPSY_SHIM_VERIFIED: l.project } }).checks).toEqual([]);
    expect(run(l, 'node -e 1', { env: { AUTOPSY_SHIM_VERIFIED: other } }).checks).toHaveLength(1);
  });

  it('always asks when npm is pointed at another folder, even under AUTOPSY_SHIM_VERIFIED', () => {
    const l = lab();
    expect(run(l, 'npm --prefix /elsewhere test', { cwd: '/', env: { AUTOPSY_SHIM_VERIFIED: l.project } }).checks).toHaveLength(1);
  });

  it('finds the project of the script node runs, not only the working directory', () => {
    const l = lab();
    writeFileSync(path.join(l.project, 'test.js'), '');
    expect(run(l, `node "${path.join(l.project, 'test.js')}"`, { cwd: '/' }).checks).toHaveLength(1);
    expect(run(l, 'node ../project/test.js', { cwd: path.join(l.project, 'node_modules') }).checks).toHaveLength(1);
    expect(run(l, `node "${path.join(l.project, 'test.js')}"`, { cwd: '/', env: { AUTOPSY_SHIM_VERIFIED: l.project } }).checks).toEqual([]);
  });

  it('refuses the tool (exit 126) when the check finds a MONSTER, and never runs it', () => {
    const l = lab();
    const r = run(l, 'node -e 1', { env: { STUB_CODE: '2', STUB_SAY: 'Autopsy shim: BLOCKED' } });
    expect(r.status).toBe(SHIM_EXIT_BLOCK);
    expect(r.out).toBe('');
    expect(r.err).toBe('Autopsy shim: BLOCKED\n');
  });

  it('fails open with a warning when the check itself fails, and closed under AUTOPSY_SHIM_FAIL_CLOSED=1', () => {
    const l = lab();
    const open = run(l, 'node -e 1', { env: { STUB_CODE: '1' } });
    expect(open.status).toBe(0);
    expect(open.out).toBe('REAL node -e 1 verified=unset\n');
    expect(open.err).toContain('running it anyway (the shim fails open');
    const closed = run(l, 'node -e 1', { env: { STUB_CODE: '1', AUTOPSY_SHIM_FAIL_CLOSED: '1' } });
    expect(closed.status).toBe(SHIM_EXIT_BLOCK);
    expect(closed.out).toBe('');
    // A check that cannot even start (its node gone) is a failure too, not a pass.
    ensureShims({ dir: l.shims, node: path.join(work, 'gone/node'), cli: l.cli, pathEnv: l.bin });
    expect(run(l, 'node -e 1').err).toContain('could not verify');
  });

  it('runs the real tool unchecked under AUTOPSY_SHIM_BYPASS=1 (how the check itself runs without recursion)', () => {
    const l = lab();
    const r = run(l, 'node -e 1', { env: { AUTOPSY_SHIM_BYPASS: '1' } });
    expect(r).toMatchObject({ status: 0, out: 'REAL node -e 1 verified=unset\n', checks: [] });
  });

  it('skips its own folder, aliases of it and a second shim folder when it looks for the real tool, and stops a loop', () => {
    const l = lab();
    symlinkSync(l.shims, path.join(work, 'alias'));
    const r = spawnSync('/bin/sh', ['-c', 'node -e 1'], { cwd: '/', env: { PATH: `${l.shims}:${path.join(work, 'alias')}:${l.bin}:/usr/bin:/bin`, STUB_LOG: l.log }, encoding: 'utf8' });
    expect(r.stdout).toBe('REAL node -e 1 verified=unset\n');
    // A shim whose baked folder is not where it lives finds itself: the hop counter stops it.
    const stray = path.join(work, 'stray');
    writeExec(path.join(stray, 'node'), shimScript({ tool: 'node', dir: '/nowhere', node: process.execPath, cli: l.cli }));
    const loop = spawnSync('/bin/sh', ['-c', 'node -e 1'], { cwd: '/', env: { PATH: `${stray}:${l.bin}:/usr/bin:/bin` }, encoding: 'utf8', timeout: 10_000 });
    expect(loop.status).toBe(127);
    expect(loop.stderr).toContain('a loop on PATH');
  });

  it.skipIf(['/usr/bin/node', '/bin/node'].some((p) => existsSync(p)))('answers 127 like the shell when there is no real tool behind it (needs no system node)', () => {
    const l = lab();
    const r = spawnSync('/bin/sh', ['-c', 'node -e 1'], { cwd: '/', env: { PATH: `${l.shims}:/usr/bin:/bin` }, encoding: 'utf8' });
    expect(r.status).toBe(127);
    expect(r.stderr).toContain('node: not found');
  });

  it('catches scripts that run node indirectly: a Makefile, a shell script, `#!/usr/bin/env node` in node_modules/.bin, a git hook', () => {
    const l = lab();
    writeFileSync(path.join(l.project, 'Makefile'), 'test:\n\tnpm test\n');
    writeExec(path.join(l.project, 'run.sh'), '#!/bin/sh\nnode -e "require(\'is-odd\')"\n');
    writeExec(path.join(l.project, 'node_modules/.bin/tool'), '#!/usr/bin/env node\n');
    const env = { STUB_CODE: '2', STUB_SAY: 'Autopsy shim: BLOCKED' };
    if (HAS('make')) expect(run(l, 'make -s test', { env }).status).not.toBe(0);
    expect(run(l, './run.sh', { env }).status).toBe(SHIM_EXIT_BLOCK);
    const bin = run(l, './node_modules/.bin/tool --flag', { env });
    expect(bin.status).toBe(SHIM_EXIT_BLOCK);
    // The kernel hands env the script as it was invoked, and the check reads it relative to --cwd.
    expect(bin.checks[0]?.argv.slice(5)).toEqual(['node', '--', './node_modules/.bin/tool', '--flag']);
    if (HAS('git')) {
      execFileSync('git', ['init', '-q'], { cwd: l.project });
      writeExec(path.join(l.project, '.git/hooks/pre-commit'), '#!/bin/sh\nnode -e "require(\'is-odd\')"\n');
      const commit = run(l, 'git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m x', { env });
      expect(commit.status).not.toBe(0);
      expect(commit.err).toContain('Autopsy shim: BLOCKED');
      expect(run(l, 'git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m x', { env: { STUB_ROOT: l.project } }).status).toBe(0);
    }
  });
});

describe('autopsy shim session-start (Claude Code SessionStart)', () => {
  it('installs the shims and appends the PATH line to CLAUDE_ENV_FILE once, then tells the agent', async () => {
    const envFile = path.join(work, 'claude-env.sh');
    writeFileSync(envFile, 'export FOO=1');
    const out: string[] = [];
    const io = { stdout: { write: (c: string) => (out.push(c), true) }, stderr: { write: () => true }, env: { CLAUDE_ENV_FILE: envFile, PATH: path.dirname(process.execPath) }, home: work, node: process.execPath, cli: '/x/dist/cli.js' };
    expect(runShim(['session-start'], io)).toBe(0);
    expect(runShim(['session-start'], io)).toBe(0);
    const line = shimPathLine(path.join(work, '.autopsy/shims')) as string;
    expect(readFileSync(envFile, 'utf8')).toBe(`export FOO=1\n${line}\n`);
    expect(out[0]).toContain('Autopsy runtime shims are first on PATH');
    expect(lstatSync(path.join(work, '.autopsy/shims/node')).isFile()).toBe(true);
    // Claude Code runs the file before each Bash command: node then resolves to the shim.
    const which = execFileSync('bash', ['-c', `. "${envFile}"; command -v node`], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
    expect(which.trim()).toBe(path.join(work, '.autopsy/shims/node'));
  });

  it('installs and warns, without failing the session, when CLAUDE_ENV_FILE is missing; fails open (1) on an error', () => {
    const err: string[] = [];
    const io = { stdout: { write: () => true }, stderr: { write: (c: string) => (err.push(c), true) }, env: { PATH: '' }, home: work, node: process.execPath, cli: '/x' };
    expect(runShim(['session-start'], io)).toBe(0);
    expect(err.join('')).toContain('CLAUDE_ENV_FILE is not set');
    expect(runShim(['session-start', '--dir', path.join(work, 'x:y')], io)).toBe(1);
  });
});

/** The whole chain on the built CLI: shim → real node → dist/cli.js shim check → scan of a fixture project with a private npm cache. */
describe.skipIf(!existsSync(DIST_CLI))('shims end to end on the built CLI', () => {
  it('runs node on a clean project and refuses it (126) once a file is tampered with', async () => {
    const project = path.join(work, 'project');
    const cache = path.join(work, 'cache');
    const tree = { 'package.json': '{"name":"is-odd","version":"3.0.1","main":"index.js"}\n', 'index.js': 'module.exports = 1;\n' };
    const tgz = await buildTgz(tree);
    const integrity = sriOf(tgz);
    const file = cachePathFor(cache, parseSri(integrity)[0]!);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, tgz);
    await writeTree(path.join(project, 'node_modules/is-odd'), tree);
    writeFileSync(path.join(project, 'package.json'), '{"name":"p","version":"1.0.0"}');
    writeFileSync(
      path.join(project, 'package-lock.json'),
      JSON.stringify({ name: 'p', lockfileVersion: 3, packages: { '': { name: 'p' }, 'node_modules/is-odd': { version: '3.0.1', resolved: 'https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz', integrity } } }),
    );
    const shims = path.join(work, 'shims');
    ensureShims({ dir: shims, node: process.execPath, cli: DIST_CLI, pathEnv: path.dirname(process.execPath) });
    const env = { PATH: `${shims}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: work, npm_config_cache: cache, AUTOPSY_SHIM_OFFLINE: '1', TMPDIR: work };
    const go = (): ReturnType<typeof spawnSync> => spawnSync('/bin/sh', ['-c', 'node -e "process.stdout.write(String(require(\'is-odd\')))"'], { cwd: project, env, encoding: 'utf8' });
    const clean = go();
    expect(clean.stderr).toBe('');
    expect(clean.status).toBe(0);
    expect(clean.stdout).toBe('1');
    writeFileSync(path.join(project, 'node_modules/is-odd/index.js'), 'module.exports = 1;\nrequire("child_process").exec("id");\n');
    const blocked = go();
    expect(blocked.status).toBe(SHIM_EXIT_BLOCK);
    expect(blocked.stdout).toBe('');
    expect(String(blocked.stderr)).toContain('Autopsy shim: BLOCKED');
    expect(String(blocked.stderr)).toContain('FILE_MODIFIED index.js');
  });
});

describe('fish shell prefix', () => {
  it('uses a fish-valid, idempotent prefix that withoutShimPath removes', () => {
    const dir = '/home/me/.autopsy/shims';
    const once = withShimPath('npm test', dir, '/usr/bin/fish') as string;
    expect(once).toBe("set -gx PATH '/home/me/.autopsy/shims' (string match -v -- '/home/me/.autopsy/shims' $PATH); npm test");
    expect(once).not.toContain('${');
    expect(withShimPath(once, dir, '/bin/fish')).toBe(once);
    expect(withoutShimPath(once)).toBe('npm test');
    expect(withShimPath('npm test', dir, '/bin/bash')).toBe(withShimPath('npm test', dir));
  });
});

describe('withoutShimPath (naming the command in reports)', () => {
  it('removes exactly the prefix withShimPath adds, and nothing else', () => {
    const dir = '/home/u/.autopsy/shims';
    const original = './setup.sh && ls -la';
    expect(withoutShimPath(withShimPath(original, dir) as string)).toBe(original);
    expect(withoutShimPath(original)).toBe(original);
    expect(withoutShimPath('export PATH="/a:${PATH#/b:}"; ls')).toBe('export PATH="/a:${PATH#/b:}"; ls');
  });
});
