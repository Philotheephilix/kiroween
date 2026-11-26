#!/usr/bin/env node
/**
 * Records a real run of cli/scripts/demo.sh into app/demo-run.json, the
 * transcript the hero terminal replays: [{ kind: 'cmd' | 'out', text }].
 *
 * demo.sh prints each command it runs as "$ <command>"; those lines become
 * `cmd` entries (without the "$ "). Everything else is `out`, SGR colour codes
 * included. The only edit is the throwaway mktemp directory, which is shown as
 * ~/depguard-demo. The recording is rejected unless the clean scan was ALIVE
 * and the tampered one a MONSTER (demo.sh exits 0 only then).
 *
 *   node scripts/record-demo.mjs     (cli/ must be installed: npm --prefix ../cli ci)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = resolve(web, '../cli');
const demo = join(cli, 'scripts', 'demo.sh');
const out = join(web, 'app', 'demo-run.json');

const ESC = '\u001b';
const SGR_OR_CSI = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, 'g');

function fail(message) {
  process.stderr.write(`record-demo: ${message}\n`);
  process.exit(1);
}

if (!existsSync(join(cli, 'dist', 'cli.js'))) {
  const build = spawnSync('npm', ['run', 'build'], { cwd: cli, stdio: 'inherit' });
  if (build.status !== 0) fail('could not build the CLI (run npm ci in cli/ first)');
}

const env = { ...process.env, DEMO_NONINTERACTIVE: '1', FORCE_COLOR: '1' };
delete env.NO_COLOR;
delete env.DEPGUARD;

// One pipe for stdout and stderr, so lines stay in the order they were written.
const run = spawnSync('bash', ['-c', 'exec bash "$0" 2>&1', demo], { cwd: web, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 });
if (run.error) fail(run.error.message);
if (run.status !== 0) fail(`demo.sh exited ${run.status}:\n${run.stdout}`);

/** The throwaway project lives in a mktemp directory; show it as ~/depguard-demo. */
function scrubPaths(text) {
  return text.replace(/(?:\/[^\s/'"`\u001b]+)+\/depguard-demo/g, '~/depguard-demo');
}

/** Only colour (SGR) sequences survive; any other control sequence is dropped. */
function keepSgrOnly(text) {
  return text.replace(SGR_OR_CSI, (seq) => (seq.endsWith('m') ? seq : '')).replace(/\r/g, '');
}

const lines = scrubPaths(keepSgrOnly(run.stdout)).split('\n');
while (lines.length > 0 && lines.at(-1) === '') lines.pop();
const recording = lines.map((line) => (line.startsWith('$ ') ? { kind: 'cmd', text: line.slice(2) } : { kind: 'out', text: line }));

// The recording must tell the story the page promises.
const plain = recording.map((entry) => entry.text.replace(SGR_OR_CSI, ''));
const scans = recording.filter((entry) => entry.kind === 'cmd' && /\b(?:dependency-guard|depguard) scan$/.test(entry.text)).length;
const verdicts = plain.filter((text) => text.startsWith('VERDICT '));
if (scans !== 2) fail(`expected two scan commands, found ${scans}`);
if (verdicts.length !== 2 || !verdicts[0]?.includes('ALIVE') || !verdicts[1]?.includes('MONSTER')) {
  fail(`expected an ALIVE then a MONSTER verdict, got ${JSON.stringify(verdicts)}`);
}
const leaked = plain.find((text) => /\/(?:tmp|var\/folders|private)\//.test(text));
if (leaked) fail(`a temp path survived scrubbing: ${leaked}`);

writeFileSync(out, `[\n${recording.map((entry) => `  ${JSON.stringify(entry)}`).join(',\n')}\n]\n`);
process.stderr.write(`record-demo: wrote ${recording.length} lines to ${out}\n`);
