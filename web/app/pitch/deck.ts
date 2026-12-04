/**
 * The pitch deck's navigation as pure functions: which slide and build step
 * are on screen, what each key, click, swipe and URL hash asks for. Deck.tsx
 * only listens for events and draws the state these return.
 */

export interface SlideMeta {
  id: string;
  /** Announced to screen readers and used as the slide region's name. */
  title: string;
  /** In-slide build steps after the first frame (0: the slide shows everything at once). */
  steps: number;
  /** What each build step adds, announced when it appears (steps entries). */
  stepLabels?: readonly string[];
}

export const SLIDES: readonly SlideMeta[] = [
  { id: 'title', title: 'Autopsy. Verify what’s installed, before it runs.', steps: 0 },
  {
    id: 'problem',
    title: 'The developer laptop is the attack surface',
    steps: 4,
    stepLabels: [
      'Binance, October 29, 2026: about 6.3 billion dollars, through a developer laptop',
      'Bybit, February 21, 2025: about 1.5 billion dollars',
      'Nx s1ngularity, August 26, 2025: a postinstall script stole keys and wallets',
      'Shai-Hulud, September to November 2025: an npm worm in more than 500 packages',
    ],
  },
  {
    id: 'lure',
    title: 'How they get in',
    steps: 1,
    stepLabels: ['Or it comes from someone you trust: a teammate’s pull request, a maintainer’s update, an official package'],
  },
  { id: 'solution', title: 'Never trust other code', steps: 0 },
  { id: 'how', title: 'How it works: every package rebuilt and examined', steps: 0 },
  { id: 'when', title: 'When it checks: wherever code is about to run', steps: 0 },
  { id: 'live', title: 'Published and live', steps: 0 },
];

export const STEPS: readonly number[] = SLIDES.map((slide) => slide.steps);

export interface DeckState {
  /** 0-based slide index. */
  slide: number;
  /** Build steps revealed on that slide, 0…steps. */
  step: number;
}

export type DeckAction =
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'first' }
  | { type: 'last' }
  /** Jump to a slide: from its first frame, or fully built (going back). */
  | { type: 'goto'; slide: number; built?: boolean };

export const START: DeckState = { slide: 0, step: 0 };

function clampSlide(slide: number, count: number): number {
  return Math.min(Math.max(0, Math.trunc(slide)), Math.max(0, count - 1));
}

/** The state after one action. Unknown or out-of-range requests leave it in range. */
export function reduce(state: DeckState, action: DeckAction, steps: readonly number[] = STEPS): DeckState {
  const count = steps.length;
  if (count === 0) return START;
  const last = count - 1;
  const stepsOf = (slide: number) => Math.max(0, steps[slide] ?? 0);
  switch (action.type) {
    case 'next':
      if (state.step < stepsOf(state.slide)) return { slide: state.slide, step: state.step + 1 };
      if (state.slide < last) return { slide: state.slide + 1, step: 0 };
      return state;
    case 'prev':
      if (state.step > 0) return { slide: state.slide, step: state.step - 1 };
      // Back onto a slide shows it as it was left: fully built.
      if (state.slide > 0) return { slide: state.slide - 1, step: stepsOf(state.slide - 1) };
      return state;
    case 'first':
      return START;
    case 'last':
      return { slide: last, step: stepsOf(last) };
    case 'goto': {
      const slide = clampSlide(action.slide, count);
      return { slide, step: action.built ? stepsOf(slide) : 0 };
    }
  }
}

export type KeyCommand = DeckAction | { type: 'fullscreen' };

export interface KeyModifiers {
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
}

/** What a key press asks the deck for; null leaves the key to the browser. */
export function keyCommand(key: string, mods: KeyModifiers = {}, count: number = SLIDES.length): KeyCommand | null {
  // Browser and OS shortcuts (reload, tab switching, copy) stay theirs.
  if (mods.ctrl || mods.meta || mods.alt) return null;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
    case 'PageDown':
    case 'Enter':
      return { type: 'next' };
    case ' ':
    case 'Spacebar':
      return mods.shift ? { type: 'prev' } : { type: 'next' };
    case 'ArrowLeft':
    case 'ArrowUp':
    case 'PageUp':
    case 'Backspace':
      return { type: 'prev' };
    case 'Home':
      return { type: 'first' };
    case 'End':
      return { type: 'last' };
    case 'f':
    case 'F':
      return { type: 'fullscreen' };
  }
  if (/^[1-9]$/.test(key)) {
    const slide = Number(key) - 1;
    return slide < count ? { type: 'goto', slide } : null;
  }
  return null;
}

/** "#3" → 2. Anything that is not a slide number in range → null (the deck starts at the first slide). */
export function parseHash(hash: string, count: number = SLIDES.length): number | null {
  const match = /^#?\/?(\d{1,3})$/.exec(hash.trim());
  if (!match) return null;
  const n = Number(match[1]);
  return n >= 1 && n <= count ? n - 1 : null;
}

export function hashFor(slide: number): string {
  return `#${slide + 1}`;
}

/**
 * The state for a slide reached through the URL (reload, back, forward, a typed hash):
 * forward from its first frame, back onto it fully built, the same slide unchanged.
 */
export function fromHash(state: DeckState, slide: number, steps: readonly number[] = STEPS): DeckState {
  if (slide === state.slide) return state;
  return reduce(state, { type: 'goto', slide, built: slide < state.slide }, steps);
}

/** A touch gesture → next or previous; null for a tap, a short drag or a mostly vertical one. */
export function swipeCommand(dx: number, dy: number, threshold = 48): 'next' | 'prev' | null {
  if (Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * 1.2) return null;
  return dx < 0 ? 'next' : 'prev';
}

/** A click on the stage: the right half moves on, the left half goes back. */
export function clickCommand(x: number, width: number): 'next' | 'prev' {
  return x >= width / 2 ? 'next' : 'prev';
}

/** What screen readers hear on arrival: the slide, its place, and the newest build step. */
export function announcement(state: DeckState, slides: readonly SlideMeta[] = SLIDES): string {
  const meta = slides[state.slide];
  if (!meta) return '';
  const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
  const head = sentence(`Slide ${state.slide + 1} of ${slides.length}: ${meta.title}`);
  const added = state.step > 0 ? meta.stepLabels?.[state.step - 1] : undefined;
  return added ? `${head} ${sentence(added)}` : head;
}
