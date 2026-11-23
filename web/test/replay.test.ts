import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { stripAnsi } from '../app/ansi.ts';
import { START, advance, endOf, isScanCommand, lightsAfter, totalDuration } from '../app/replay.ts';
import type { DemoLine } from '../app/replay.ts';

const recording: DemoLine[] = JSON.parse(readFileSync(new URL('../app/demo-run.json', import.meta.url), 'utf8'));

describe('demo-run.json (the committed recording)', () => {
  it('is a list of cmd/out lines', () => {
    assert.ok(recording.length > 10);
    for (const line of recording) {
      assert.ok(line.kind === 'cmd' || line.kind === 'out', JSON.stringify(line));
      assert.equal(typeof line.text, 'string');
      if (line.kind === 'cmd') assert.ok(!line.text.startsWith('$ '), 'commands are stored without their prompt');
    }
  });

  it('tells the promised story: clean scan ALIVE, tamper, rescan MONSTER, exit 1', () => {
    const plain = recording.map((line) => stripAnsi(line.text));
    const verdicts = plain.filter((text) => text.startsWith('VERDICT '));
    assert.equal(verdicts.length, 2);
    assert.match(verdicts[0] ?? '', /ALIVE/);
    assert.match(verdicts[1] ?? '', /MONSTER/);
    assert.ok(recording.some((line) => line.kind === 'cmd' && line.text.includes('>> node_modules/is-odd/index.js')));
    assert.deepEqual(recording.slice(-2), [
      { kind: 'cmd', text: 'echo $?' },
      { kind: 'out', text: '1' },
    ]);
  });

  it('keeps colour but leaks no temp directory', () => {
    assert.ok(recording.some((line) => line.text.includes('\u001b[31m')));
    for (const line of recording) assert.doesNotMatch(line.text, /\/tmp\/|\/var\/folders\//);
  });
});

describe('organ lights', () => {
  it('end on the tampered patient: byte-diff condemns, the rest pass, verdict MONSTER', () => {
    const lights = lightsAfter(recording, recording.length);
    assert.equal(lights.verdict, 'MONSTER');
    assert.equal(lights.scanning, false);
    assert.equal(lights.patient, 'is-number@6.0.0');
    // The last patient on the table is the ALIVE one, after the MONSTER block.
    assert.deepEqual(
      Object.values(lights.organs).map((o) => o.lamp),
      ['alive', 'alive', 'alive', 'alive'],
    );
  });

  it('light up organ by organ inside the MONSTER block', () => {
    const graphDrift = recording.findIndex((line) => stripAnsi(line.text).includes('✓ graph-drift'));
    const lights = lightsAfter(recording, graphDrift + 1);
    assert.equal(lights.patient, 'is-odd@3.0.1');
    assert.equal(lights.patientVerdict, 'MONSTER');
    assert.equal(lights.organs['byte-diff'].lamp, 'monster');
    assert.equal(lights.organs['script-sniffer'].lamp, 'alive');
    assert.equal(lights.organs.provenance.lamp, 'alive');
    assert.equal(lights.organs['graph-drift'].lamp, 'alive');
  });

  it('go pending when a scan starts and report the clean verdict', () => {
    const firstScan = recording.findIndex(isScanCommand);
    assert.ok(firstScan > 0);
    const during = lightsAfter(recording, firstScan + 1);
    assert.equal(during.scanning, true);
    assert.ok(Object.values(during.organs).every((o) => o.lamp === 'pending'));
    const firstVerdict = recording.findIndex((line) => stripAnsi(line.text).startsWith('VERDICT '));
    assert.equal(lightsAfter(recording, firstVerdict + 1).verdict, 'ALIVE');
  });

  it('beat every time a lamp is set, even to the same state', () => {
    const lines: DemoLine[] = [
      { kind: 'cmd', text: 'npx dependency-guard scan' },
      { kind: 'out', text: '✓ ALIVE    a@1.0.0  node_modules/a' },
      { kind: 'out', text: '✓ ALIVE    b@1.0.0  node_modules/b' },
    ];
    const one = lightsAfter(lines, 2);
    const two = lightsAfter(lines, 3);
    assert.equal(two.organs['byte-diff'].lamp, one.organs['byte-diff'].lamp);
    assert.equal(two.organs['byte-diff'].beat, one.organs['byte-diff'].beat + 1);
  });

  it('ignore output outside a scan', () => {
    const lines: DemoLine[] = [{ kind: 'out', text: '   ✗ byte-diff  something' }];
    assert.deepEqual(lightsAfter(lines, 1), lightsAfter(lines, 0));
  });
});

describe('timeline', () => {
  it('types every command character by character and reaches the end', () => {
    let cursor = START;
    let frames = 0;
    for (let step = advance(recording, cursor); step; step = advance(recording, cursor)) {
      assert.ok(step.delay > 0);
      cursor = step.next;
      frames++;
    }
    assert.deepEqual(cursor, endOf(recording));
    const typed = recording.filter((l) => l.kind === 'cmd').reduce((n, l) => n + l.text.length + 1, 0);
    const outputs = recording.filter((l) => l.kind === 'out').length;
    assert.equal(frames, typed + outputs);
  });

  it('is deterministic and lasts a watchable 15 to 40 seconds', () => {
    const total = totalDuration(recording);
    assert.equal(total, totalDuration(recording));
    assert.ok(total >= 15_000 && total <= 40_000, `replay lasts ${total} ms`);
  });
});
