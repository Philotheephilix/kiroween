/**
 * The pitch deck's navigation (app/pitch/deck.ts): keys, build steps, the URL
 * hash, clicks and swipes.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SLIDES, START, STEPS, announcement, clickCommand, fromHash, hashFor, keyCommand, parseHash, reduce, swipeCommand } from '../app/pitch/deck.ts';
import type { DeckAction, DeckState } from '../app/pitch/deck.ts';

const run = (actions: DeckAction[], from: DeckState = START, steps: readonly number[] = STEPS) =>
  actions.reduce((state, action) => reduce(state, action, steps), from);
const next: DeckAction = { type: 'next' };
const prev: DeckAction = { type: 'prev' };

describe('the deck', () => {
  it('has the seven slides of the brief, in order, with builds on the hacks and the lure', () => {
    assert.deepEqual(
      SLIDES.map((s) => s.id),
      ['title', 'problem', 'lure', 'solution', 'how', 'when', 'live'],
    );
    assert.deepEqual(STEPS, [0, 4, 1, 0, 0, 0, 0]);
    for (const slide of SLIDES) assert.equal(slide.stepLabels?.length ?? 0, slide.steps, slide.id);
  });
});

describe('next and previous', () => {
  it('reveal every build step before moving on, then stop at the last slide', () => {
    const seen: string[] = [];
    let state = START;
    for (let i = 0; i < 20; i++) {
      seen.push(`${state.slide + 1}.${state.step}`);
      state = reduce(state, next);
    }
    assert.deepEqual(seen.slice(0, 12), ['1.0', '2.0', '2.1', '2.2', '2.3', '2.4', '3.0', '3.1', '4.0', '5.0', '6.0', '7.0']);
    assert.deepEqual(state, { slide: 6, step: 0 });
  });

  it('step back through the builds, land on the previous slide fully built, and stop at the first', () => {
    assert.deepEqual(run([prev], { slide: 1, step: 3 }), { slide: 1, step: 2 });
    assert.deepEqual(run([prev], { slide: 2, step: 0 }), { slide: 1, step: 4 });
    assert.deepEqual(run([prev], { slide: 3, step: 0 }), { slide: 2, step: 1 });
    assert.deepEqual(run([prev, prev, prev]), START);
  });

  it('are inverses inside a slide', () => {
    const middle = { slide: 1, step: 2 };
    assert.deepEqual(run([next, prev], middle), middle);
    assert.deepEqual(run([prev, next], middle), middle);
  });

  it('jump to the ends and to a slide, clamped into range', () => {
    assert.deepEqual(run([{ type: 'last' }]), { slide: 6, step: 0 });
    assert.deepEqual(run([{ type: 'first' }], { slide: 4, step: 0 }), START);
    assert.deepEqual(run([{ type: 'goto', slide: 1 }]), { slide: 1, step: 0 });
    assert.deepEqual(run([{ type: 'goto', slide: 1, built: true }]), { slide: 1, step: 4 });
    assert.deepEqual(run([{ type: 'goto', slide: 99 }]), { slide: 6, step: 0 });
    assert.deepEqual(run([{ type: 'goto', slide: -3 }]), START);
  });

  it('work for any deck shape, an empty one included', () => {
    assert.deepEqual(run([next, next, next], START, [2]), { slide: 0, step: 2 });
    assert.deepEqual(run([{ type: 'last' }], START, [0, 0, 3]), { slide: 2, step: 3 });
    assert.deepEqual(run([next], START, []), START);
  });
});

describe('keys', () => {
  it('move forward with →, ↓, Page Down, Space and Enter, back with ←, ↑, Page Up, Backspace and Shift+Space', () => {
    for (const key of ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter']) assert.deepEqual(keyCommand(key), { type: 'next' }, key);
    for (const key of ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace']) assert.deepEqual(keyCommand(key), { type: 'prev' }, key);
    assert.deepEqual(keyCommand(' ', { shift: true }), { type: 'prev' });
  });

  it('jump with Home, End and the digits 1–7, and toggle full screen with f', () => {
    assert.deepEqual(keyCommand('Home'), { type: 'first' });
    assert.deepEqual(keyCommand('End'), { type: 'last' });
    assert.deepEqual(keyCommand('1'), { type: 'goto', slide: 0 });
    assert.deepEqual(keyCommand('3'), { type: 'goto', slide: 2 });
    assert.deepEqual(keyCommand('7'), { type: 'goto', slide: 6 });
    assert.equal(keyCommand('8'), null);
    assert.equal(keyCommand('0'), null);
    assert.deepEqual(keyCommand('f'), { type: 'fullscreen' });
    assert.deepEqual(keyCommand('F'), { type: 'fullscreen' });
  });

  it('leave browser shortcuts and other keys alone', () => {
    assert.equal(keyCommand('ArrowRight', { alt: true }), null);
    assert.equal(keyCommand('f', { ctrl: true }), null);
    assert.equal(keyCommand('r', { meta: true }), null);
    assert.equal(keyCommand('Tab'), null);
    assert.equal(keyCommand('x'), null);
  });
});

describe('the URL hash', () => {
  it('names slides from 1', () => {
    assert.equal(hashFor(0), '#1');
    assert.equal(hashFor(6), '#7');
    for (let i = 0; i < SLIDES.length; i++) assert.equal(parseHash(hashFor(i)), i);
  });

  it('accepts #3, 3 and #/3, and rejects everything else', () => {
    assert.equal(parseHash('#3'), 2);
    assert.equal(parseHash('3'), 2);
    assert.equal(parseHash('#/3'), 2);
    for (const bad of ['', '#', '#0', '#8', '#-1', '#2.5', '#abc', '#3x', '#1e1', '#00012']) assert.equal(parseHash(bad), null, bad);
  });

  it('enters a slide forward from its first frame and backward fully built; the same slide is unchanged', () => {
    assert.deepEqual(fromHash(START, 1), { slide: 1, step: 0 });
    assert.deepEqual(fromHash({ slide: 3, step: 0 }, 1), { slide: 1, step: 4 });
    const midBuild = { slide: 1, step: 2 };
    assert.equal(fromHash(midBuild, 1), midBuild);
  });
});

describe('pointer', () => {
  it('a click on the right half moves on, on the left half goes back', () => {
    assert.equal(clickCommand(1500, 1920), 'next');
    assert.equal(clickCommand(960, 1920), 'next');
    assert.equal(clickCommand(959, 1920), 'prev');
  });

  it('a horizontal swipe turns the page; taps and vertical drags do not', () => {
    assert.equal(swipeCommand(-120, 10), 'next');
    assert.equal(swipeCommand(120, -20), 'prev');
    assert.equal(swipeCommand(-20, 0), null);
    assert.equal(swipeCommand(-80, 200), null);
  });
});

describe('announcements', () => {
  it('name the slide and its place, plus the newest build step', () => {
    assert.equal(announcement(START), 'Slide 1 of 7: Autopsy. Verify what’s installed, before it runs.');
    assert.match(announcement({ slide: 1, step: 1 }), /^Slide 2 of 7: The developer laptop is the attack surface\. Binance/);
    assert.match(announcement({ slide: 2, step: 1 }), /someone you trust/);
    assert.equal(announcement({ slide: 99, step: 0 }), '');
  });
});
