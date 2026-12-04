'use client';

/**
 * The deck's living background: the landing hero's dot matrix (the same
 * 11 px grid, four tiers, two slow sine waves), full screen behind every
 * slide, with a mood per slide that it eases into over about a second.
 *
 * Moods are read from the active slide's DOM, so each slide places its own
 * effects where its drawing is:
 *   data-field="focus"   dims the field in a soft ellipse behind the element (legibility)
 *   data-field="word"    draws the element's text in dots (the title wordmark)
 *   data-field="infect"  hot specks spreading from the element (data-field-size: share of the screen diagonal)
 *   data-field="tone"    a front that recolours the whole field from the element: data-field-tone="red|green"
 *   data-field="pulse"   a ripple from the element: data-field-tone="life|rot"
 * plus data-field-step (the build step that arms it), data-field-at (ms after
 * that) and data-field-every (repeat period, ms). Slides can also dispatch
 * FIELD_EVENT on window for a one-off tone front or ripple.
 *
 * Tone: green is the landing page's forest; red is a deep blood red for the
 * hacks and every MONSTER moment. The ground and all four tiers follow it.
 *
 * Cost control as in the hero: separable waves, bitmap capped at 2x device
 * pixels, 30 fps on small or touch screens, no drawing in hidden tabs. With
 * reduced motion it paints still frames of each slide's final state, and
 * colours switch at once.
 */
import { useEffect, useRef } from 'react';

export const FIELD_EVENT = 'autopsy-pitch:field';

export type FieldEventDetail =
  | { kind: 'tone'; tone: 'red' | 'green'; x: number; y: number }
  | { kind: 'ripple'; tone: 'life' | 'rot'; x: number; y: number };

/** Ask the field for a front or a ripple centred on an element. */
export function fieldEvent(element: Element | null, detail: { kind: 'tone'; tone: 'red' | 'green' } | { kind: 'ripple'; tone: 'life' | 'rot' }) {
  if (!element) return;
  const box = element.getBoundingClientRect();
  window.dispatchEvent(new CustomEvent<FieldEventDetail>(FIELD_EVENT, { detail: { ...detail, x: box.left + box.width / 2, y: box.top + box.height / 2 } as FieldEventDetail }));
}

interface Mood {
  /** Brightness of the waves, 0–1. */
  level: number;
  /** 0 forest, 1 blood red, on arrival. */
  tone: number;
}

/** One per slide (deck.ts SLIDES). */
const MOODS: readonly Mood[] = [
  { level: 1, tone: 0 }, // title: the hero at full life
  { level: 0.8, tone: 0 }, // the hacks: green until the first one lands, then it floods red
  { level: 0.85, tone: 1 }, // how they get in
  { level: 0.85, tone: 1 }, // the solution: red until the checkpoint heals it
  { level: 0.6, tone: 0 }, // how it works
  { level: 0.6, tone: 0 }, // when it checks
  { level: 0.85, tone: 0 }, // live on npm
];

type Rgb = readonly [number, number, number];
const hex = (value: string): Rgb => [Number.parseInt(value.slice(1, 3), 16), Number.parseInt(value.slice(3, 5), 16), Number.parseInt(value.slice(5, 7), 16)];

const GREEN = { ground: hex('#14281d'), tiers: ['#2a4e37', '#447654', '#68ac7b', '#b0e6bc'].map(hex), hot: hex('#f4978e') };
// Cream text on #2a0f12 is 14.6:1; the muted copy colour (#d4b3ae) 9.4:1.
const RED = { ground: hex('#2a0f12'), tiers: ['#501a20', '#7d272e', '#b33d43', '#ea7a75'].map(hex), hot: hex('#ffa79c') };
const WORD = ['#b0e6bc', '#ebe9dc'];

const mix = (a: Rgb, b: Rgb, t: number) => `rgb(${Math.round(a[0] + (b[0] - a[0]) * t)} ${Math.round(a[1] + (b[1] - a[1]) * t)} ${Math.round(a[2] + (b[2] - a[2]) * t)})`;

interface Palette {
  ground: string;
  tiers: string[];
  hot: string;
}

function palette(t: number): Palette {
  return {
    ground: mix(GREEN.ground, RED.ground, t),
    tiers: GREEN.tiers.map((g, i) => mix(g, RED.tiers[i]!, t)),
    hot: mix(GREEN.hot, RED.hot, t),
  };
}

const RIPPLE_SPEED = 0.32; // px per ms
const RIPPLE_BAND = 20;
const FRONT_SPEED = 1.1; // px per ms: across a 1080p screen in about 2 s
const FRONT_BAND = 34;
const INFECT_GROW = 2600;
const STILL_TIME = 2600;

interface Ripple {
  x: number;
  y: number;
  born: number;
  rot: boolean;
  reach: number;
}

interface Source {
  key: string;
  x: number;
  y: number;
  born: number;
  size: number;
  strength: number;
  target: number;
}

interface Front {
  x: number;
  y: number;
  born: number;
  to: number;
}

interface Scheduled {
  el: Element;
  kind: 'tone' | 'pulse';
  tone: string;
  step: number;
  at: number;
  every: number;
  /** Occurrences already fired in this visit. */
  fired: number;
}

export interface FieldProps {
  /** Active slide (0-based) and its build step. */
  slide: number;
  step: number;
  /** Changes every time the slide is entered, so its mood replays. */
  visit: number;
  /** Told when the field turns red or back to green, so the slide chrome can follow. */
  onTone?: (red: boolean) => void;
}

export function Field({ slide, step, visit, onTone }: FieldProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const api = useRef<{ update: (slide: number, visit: number, step: number) => void } | null>(null);
  const toneRef = useRef(onTone);
  toneRef.current = onTone;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d', { alpha: false });
    if (!canvas || !ctx) return;

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const coarse = window.matchMedia('(pointer: coarse)');
    let width = 0;
    let height = 0;
    let spacing = 11;
    let dot = 2;
    let cols = 0;
    let rows = 0;
    let frameGap = 1000 / 60;
    let dim = new Float32Array(0);
    let dimTarget = new Float32Array(0);
    let boost = new Float32Array(0);
    let rotBand = new Uint8Array(0);
    let seed = new Float32Array(0);
    let word = new Uint8Array(0);
    let wordDelay = new Float32Array(0);
    let colWave = new Float32Array(0);
    let rowWave = new Float32Array(0);
    let diagWave = new Float32Array(0);
    let buckets: Int32Array[] = [];
    const counts = new Int32Array(16);

    let mood: Mood = MOODS[0]!;
    let current = 0;
    let currentStep = 0;
    const stepAt: number[] = [];
    let level = mood.level;
    let tone = 0;
    let toneTarget = 0;
    let reportedRed: boolean | null = null;
    let front: Front | null = null;
    let wordOn = false;
    let wordAt = 0;
    let sources: Source[] = [];
    let scheduled: Scheduled[] = [];
    const ripples: Ripple[] = [];
    let raf = 0;
    let last = 0;
    let lastFrame = performance.now();

    const report = () => {
      const red = (front ? front.to : toneTarget) > 0.5;
      if (red !== reportedRed) {
        reportedRed = red;
        toneRef.current?.(red);
      }
    };

    const activeSlide = () => document.querySelector(`[data-slide-index="${current}"]`);
    const anchors = (kind: string) => Array.from(activeSlide()?.querySelectorAll(`[data-field="${kind}"]`) ?? []);
    const centre = (el: Element) => {
      const box = el.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2, box };
    };
    const num = (el: Element, name: string, fallback: number) => {
      const value = Number(el.getAttribute(`data-field-${name}`));
      return Number.isFinite(value) && el.hasAttribute(`data-field-${name}`) ? value : fallback;
    };

    /** Dims behind the slide's text: 0.32 inside each ellipse, easing to 1 outside. */
    const measureFocus = () => {
      dimTarget = new Float32Array(cols * rows).fill(1);
      for (const el of anchors('focus')) {
        const { x: cx, y: cy, box } = centre(el);
        if (box.width === 0) continue;
        const rx = Math.max(box.width / 2 + 60, 120);
        const ry = Math.max(box.height / 2 + 50, 80);
        for (let r = 0; r < rows; r++) {
          const dy = (r * spacing + spacing / 2 - cy) / ry;
          for (let c = 0; c < cols; c++) {
            const dx = (c * spacing + spacing / 2 - cx) / rx;
            const t = Math.min(1, Math.max(0, (Math.sqrt(dx * dx + dy * dy) - 0.8) / 0.5));
            const i = r * cols + c;
            dimTarget[i] = Math.min(dimTarget[i]!, 0.32 + 0.68 * t * t * (3 - 2 * t));
          }
        }
      }
    };

    /** The wordmark: the element's text rendered at one pixel per dot; a dot is lit where the glyphs cover it. */
    const measureWord = (keepForFade = false) => {
      const el = anchors('word')[0] as HTMLElement | undefined;
      // Leaving the title, the old mask stays so the word can dissolve where it stood.
      if (!el && keepForFade && word.length === cols * rows) return;
      word = new Uint8Array(cols * rows);
      wordDelay = new Float32Array(cols * rows);
      document.documentElement.toggleAttribute('data-pitch-wordmark', false);
      if (!el || cols === 0) return;
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const size = Number.parseFloat(style.fontSize);
      // Below about nine dots of cap height the word would not read; the real text stays visible then.
      if (!(size * 0.7 >= spacing * 9) || box.width === 0) return;
      const mask = document.createElement('canvas');
      mask.width = cols;
      mask.height = rows;
      const m = mask.getContext('2d', { willReadFrequently: true });
      if (!m) return;
      m.scale(1 / spacing, 1 / spacing);
      m.font = `${style.fontWeight} ${size}px ${style.fontFamily}`;
      if ('letterSpacing' in m) (m as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
      m.textAlign = 'center';
      m.textBaseline = 'middle';
      m.fillStyle = '#fff';
      m.fillText(el.textContent ?? '', box.left + box.width / 2, box.top + box.height / 2 + size * 0.04);
      const pixels = m.getImageData(0, 0, cols, rows).data;
      let lit = 0;
      for (let i = 0; i < cols * rows; i++) {
        if (pixels[i * 4 + 3]! > 110) {
          word[i] = 1;
          lit++;
          const c = i % cols;
          const x = c * spacing;
          wordDelay[i] = 120 + Math.max(0, Math.min(1, (x - box.left) / box.width)) * 760 + seed[i]! * 260;
        }
      }
      if (lit > 0) document.documentElement.toggleAttribute('data-pitch-wordmark', true);
    };

    const measureAll = (keepWord = false) => {
      measureFocus();
      measureWord(keepWord);
      // Infection sources follow their elements when the layout moves.
      for (const el of anchors('infect')) {
        const key = el.getAttribute('data-field-key') ?? '';
        const source = sources.find((s) => s.key === `${current}:${key}`);
        if (source) Object.assign(source, centre(el));
      }
    };

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      const stage = document.querySelector('.pitch-stage');
      const stageWidth = stage?.getBoundingClientRect().width || width;
      spacing = Math.min(12, Math.max(8, Math.round(stageWidth / 175)));
      dot = spacing >= 10 ? 2 : 1.6;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(width / spacing);
      rows = Math.ceil(height / spacing);
      const n = cols * rows;
      boost = new Float32Array(n);
      rotBand = new Uint8Array(n);
      seed = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const h = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
        seed[i] = h - Math.floor(h);
      }
      colWave = new Float32Array(cols);
      rowWave = new Float32Array(rows);
      diagWave = new Float32Array(cols + rows);
      buckets = Array.from({ length: 16 }, () => new Int32Array(n));
      frameGap = width < 768 || coarse.matches ? 1000 / 30 : 1000 / 60;
      measureAll();
      dim = Float32Array.from(dimTarget);
      paintNow();
    };

    const startFront = (x: number, y: number, to: number, now: number) => {
      if (front) {
        tone = front.to;
        if (front.to === 0) clearSources();
      }
      toneTarget = to;
      if (reduce.matches || Math.abs(tone - to) < 0.01) {
        tone = to;
        front = null;
        if (to === 0) clearSources();
      } else {
        front = { x, y, born: now, to };
      }
      report();
    };

    const clearSources = () => {
      sources = [];
    };

    const ripple = (x: number, y: number, rot: boolean, now: number) => {
      if (reduce.matches) return;
      if (ripples.length >= 8) ripples.shift();
      ripples.push({ x, y, born: now, rot, reach: Math.hypot(width, height) * 0.55 });
    };

    /** The slide's infection sources for the current step: new ones grow, removed ones fade. */
    const syncSources = (now: number) => {
      const wanted = new Set<string>();
      for (const el of anchors('infect')) {
        if (num(el, 'step', 0) > currentStep) continue;
        const key = `${current}:${el.getAttribute('data-field-key') ?? ''}`;
        wanted.add(key);
        if (sources.some((s) => s.key === key)) {
          const s = sources.find((x) => x.key === key)!;
          s.target = 1;
          continue;
        }
        const { x, y } = centre(el);
        const delay = num(el, 'at', 0);
        sources.push({ key, x, y, born: now + delay, size: num(el, 'size', 0.3), strength: 0, target: 1 });
      }
      for (const s of sources) if (s.key.startsWith(`${current}:`) && !wanted.has(s.key)) s.target = 0;
    };

    const enter = (index: number, now: number) => {
      current = index;
      mood = MOODS[index] ?? MOODS[0]!;
      stepAt.length = 0;
      for (let k = 0; k <= currentStep; k++) stepAt[k] = now;
      if (front) {
        tone = front.to;
        if (front.to === 0) clearSources();
        front = null;
      }
      toneTarget = mood.tone;
      if (reduce.matches) tone = toneTarget;
      // Infection lingers into the next slide only if it is still red there; otherwise it fades.
      for (const s of sources) if (!s.key.startsWith(`${index}:`) && toneTarget === 0) s.target = 0;
      ripples.length = 0;
      scheduled = [];
      for (const kind of ['tone', 'pulse'] as const) {
        for (const el of anchors(kind)) {
          scheduled.push({ el, kind, tone: el.getAttribute('data-field-tone') ?? '', step: num(el, 'step', 0), at: num(el, 'at', 0), every: num(el, 'every', 0), fired: 0 });
        }
      }
      // Arriving on a slide already built past a one-off tone change (going back), take that tone at once:
      // the flood already happened on the way forward.
      for (const job of scheduled) {
        if (job.kind !== 'tone' || job.every > 0 || job.step === 0 || job.step > currentStep) continue;
        job.fired = 1;
        toneTarget = job.tone === 'red' ? 1 : 0;
      }
      const hadWord = wordOn;
      wordOn = anchors('word').length > 0;
      if (wordOn !== hadWord) wordAt = now;
      measureAll(true);
      syncSources(now);
      report();
    };

    const setStep = (next: number, now: number) => {
      const was = currentStep;
      currentStep = next;
      for (let k = was + 1; k <= next; k++) stepAt[k] = now;
      for (const job of scheduled) {
        if (job.step > next) job.fired = 0;
      }
      // Stepping back below every red build returns the slide to its arrival tone.
      if (next < was) {
        const redSteps = scheduled.filter((j) => j.kind === 'tone' && j.tone === 'red' && j.step <= next);
        if (redSteps.length === 0 && mood.tone === 0) {
          if (front) front = null;
          toneTarget = 0;
          if (reduce.matches) tone = 0;
          report();
        }
      }
      syncSources(now);
    };

    /** Fires every scheduled front and ripple that has come due. */
    const runSchedule = (now: number) => {
      for (const job of scheduled) {
        const since = stepAt[job.step];
        if (since === undefined || job.step > currentStep) continue;
        // With reduced motion only one-off tone changes apply, at once; repeats and ripples are motion.
        if (reduce.matches) {
          if (job.kind === 'tone' && job.every === 0 && job.fired === 0) {
            job.fired = 1;
            const { x, y } = centre(job.el);
            startFront(x, y, job.tone === 'red' ? 1 : 0, now);
          }
          continue;
        }
        const due = now - since - job.at;
        if (due < 0) continue;
        const occurrences = job.every > 0 ? Math.floor(due / job.every) + 1 : 1;
        if (occurrences <= job.fired) continue;
        job.fired = occurrences;
        const { x, y } = centre(job.el);
        if (job.kind === 'tone') startFront(x, y, job.tone === 'red' ? 1 : 0, now);
        else ripple(x, y, job.tone === 'rot', now);
      }
    };

    const draw = (now: number, still: boolean) => {
      const dt = Math.min(100, Math.max(0, now - lastFrame));
      lastFrame = now;
      const ease = still ? 1 : Math.min(1, dt / 320);
      const t = (still ? STILL_TIME : now) * 0.0012;

      runSchedule(now);

      level += (mood.level - level) * ease;
      if (!front) {
        tone += (toneTarget - tone) * (still ? 1 : Math.min(1, dt / 300));
        if (Math.abs(toneTarget - tone) < 0.003) tone = toneTarget;
      }
      for (let i = 0; i < dim.length; i++) dim[i]! += (dimTarget[i]! - dim[i]!) * ease;
      for (let i = sources.length - 1; i >= 0; i--) {
        const s = sources[i]!;
        s.strength += (s.target - s.strength) * (still ? 1 : Math.min(1, dt / 450));
        if (s.target === 0 && s.strength < 0.02) sources.splice(i, 1);
      }

      const frontRadius = front ? (now - front.born) * FRONT_SPEED : 0;
      if (front) {
        const far = Math.max(Math.hypot(front.x, front.y), Math.hypot(width - front.x, front.y), Math.hypot(front.x, height - front.y), Math.hypot(width - front.x, height - front.y));
        if (frontRadius > far + FRONT_BAND) {
          tone = front.to;
          if (front.to === 0) clearSources();
          front = null;
        }
      }

      for (let c = 0; c < cols; c++) colWave[c] = Math.sin(c * 0.07 + t);
      for (let r = 0; r < rows; r++) rowWave[r] = Math.cos(r * 0.07 + t * 0.7);
      for (let k = 0; k < cols + rows; k++) diagWave[k] = Math.sin(k * 0.04 - t * 1.1);

      // Ripples brighten (life) or burn (rot) a band of dots; each touches only its own box.
      boost.fill(0);
      rotBand.fill(0);
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i]!;
        const radius = (now - rp.born) * RIPPLE_SPEED;
        if (radius > rp.reach) {
          ripples.splice(i, 1);
          continue;
        }
        const fade = 1 - radius / rp.reach;
        const reach = radius + RIPPLE_BAND;
        const c0 = Math.max(0, Math.floor((rp.x - reach) / spacing));
        const c1 = Math.min(cols - 1, Math.ceil((rp.x + reach) / spacing));
        const r0 = Math.max(0, Math.floor((rp.y - reach) / spacing));
        const r1 = Math.min(rows - 1, Math.ceil((rp.y + reach) / spacing));
        for (let r = r0; r <= r1; r++) {
          const dy = r * spacing + spacing / 2 - rp.y;
          for (let c = c0; c <= c1; c++) {
            const dx = c * spacing + spacing / 2 - rp.x;
            if (Math.abs(Math.sqrt(dx * dx + dy * dy) - radius) < RIPPLE_BAND) {
              const i2 = r * cols + c;
              if (rp.rot) {
                if (seed[i2]! < 0.75 * fade + 0.1) rotBand[i2] = 1;
              } else boost[i2] = Math.max(boost[i2]!, 0.45 * fade + 0.1);
            }
          }
        }
      }

      const live = sources.filter((s) => s.strength > 0.01 && now >= s.born);
      const diagonal = Math.hypot(width, height);
      const radii = live.map((s) => {
        const p = still ? 1 : Math.min(1, (now - s.born) / INFECT_GROW);
        // Grows fast, then keeps creeping outward slowly: the infection never quite stops.
        const creep = still ? 0 : Math.max(0, now - s.born - INFECT_GROW) * 0.006;
        return (1 - (1 - p) ** 3) * s.size * diagonal + creep;
      });
      const flicker = still ? 0 : now * 0.004;
      const wordAge = now - wordAt;

      counts.fill(0);
      for (let r = 0; r < rows; r++) {
        const y = r * spacing + spacing / 2;
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const x = c * spacing + spacing / 2;
          if (word[i]) {
            const shown = still ? wordOn : wordOn ? wordAge > wordDelay[i]! : wordAge < wordDelay[i]! * 0.5;
            if (shown) {
              const bucket = 14 + (colWave[c]! * rowWave[r]! > 0.25 ? 1 : 0);
              buckets[bucket]![counts[bucket]!++] = i;
              continue;
            }
          }
          // Inside a front the dot already has the colour the field is turning to.
          let inside = false;
          if (front) {
            const fx = x - front.x;
            const fy = y - front.y;
            const d = Math.sqrt(fx * fx + fy * fy);
            inside = d < frontRadius;
            if (Math.abs(d - frontRadius) < FRONT_BAND) boost[i] = Math.max(boost[i]!, 0.5);
          }
          const pal = inside ? 1 : 0;
          const healed = inside && front!.to === 0;
          let hot = rotBand[i] === 1;
          if (!hot && !healed && live.length > 0) {
            let inf = 0;
            for (let k = 0; k < live.length; k++) {
              const s = live[k]!;
              const radius = radii[k]!;
              if (radius <= 0) continue;
              const dx = x - s.x;
              const dy = y - s.y;
              const d2 = dx * dx + dy * dy;
              if (d2 >= radius * radius) continue;
              // At most about a third of the dots burn, densest where the source hangs.
              inf = Math.max(inf, s.strength * 0.36 * Math.min(1, (1 - Math.sqrt(d2) / radius) * 1.6));
            }
            // Fewer specks behind text (the focus dim), and each one flickers.
            const threshold = seed[i]! * (0.8 + 0.2 * Math.sin(flicker + seed[i]! * 40)) + 0.02;
            hot = inf * dim[i]! * dim[i]! > threshold;
          }
          if (hot) {
            const bucket = pal * 5 + 4;
            buckets[bucket]![counts[bucket]!++] = i;
            continue;
          }
          const value = ((colWave[c]! * rowWave[r]! + diagWave[c + r]! + 2) / 4) * dim[i]! * level + boost[i]!;
          const tier = Math.max(0, Math.min(3, Math.floor(value * 4)));
          const bucket = pal * 5 + tier;
          buckets[bucket]![counts[bucket]!++] = i;
        }
      }

      const outside = palette(tone);
      const insidePalette = front ? palette(front.to) : outside;
      ctx.fillStyle = outside.ground;
      ctx.fillRect(0, 0, width, height);
      if (front) {
        ctx.fillStyle = insidePalette.ground;
        ctx.beginPath();
        ctx.arc(front.x, front.y, frontRadius, 0, Math.PI * 2);
        ctx.fill();
      }
      const paint = (bucket: number, colour: string, size: number) => {
        const n = counts[bucket]!;
        if (n === 0) return;
        ctx.fillStyle = colour;
        const list = buckets[bucket]!;
        const half = size / 2;
        for (let k = 0; k < n; k++) {
          const i = list[k]!;
          const c = i % cols;
          const r = (i - c) / cols;
          ctx.fillRect(c * spacing + spacing / 2 - half, r * spacing + spacing / 2 - half, size, size);
        }
      };
      for (const [pal, colours] of [
        [0, outside],
        [1, insidePalette],
      ] as const) {
        for (let tier = 0; tier < 4; tier++) paint(pal * 5 + tier, colours.tiers[tier]!, dot);
        paint(pal * 5 + 4, colours.hot, dot * 1.35);
      }
      paint(14, WORD[0]!, Math.min(spacing - 3, dot * 2.5));
      paint(15, WORD[1]!, Math.min(spacing - 3, dot * 2.5));
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < frameGap - 1) return;
      last = now;
      draw(now, false);
    };

    /** A still frame now (reduced motion, or a hidden tab coming back). */
    function paintNow() {
      if (reduce.matches) draw(performance.now(), true);
    }

    const running = () => raf !== 0;
    const sync = () => {
      const should = !document.hidden && !reduce.matches;
      if (should && !running()) {
        lastFrame = performance.now();
        raf = requestAnimationFrame(loop);
      }
      if (!should && running()) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      paintNow();
    };

    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<FieldEventDetail>).detail;
      if (!detail) return;
      const now = performance.now();
      if (detail.kind === 'tone') {
        if (reduce.matches) return; // a passing flash is motion; the slide's own tone stands
        startFront(detail.x, detail.y, detail.tone === 'red' ? 1 : 0, now);
      } else ripple(detail.x, detail.y, detail.tone === 'rot', now);
    };

    let seenVisit = -1;
    let pending = 0;
    api.current = {
      update: (index, visit, step) => {
        if (visit !== seenVisit || index !== current) {
          seenVisit = visit;
          // A new visit: wait for the slide's layout (and its swap from hidden) before measuring anchors.
          cancelAnimationFrame(pending);
          pending = requestAnimationFrame(() => {
            currentStep = step;
            enter(index, performance.now());
            paintNow();
          });
          return;
        }
        setStep(step, performance.now());
        paintNow();
      },
    };

    resize();
    canvas.dataset.ready = 'true';
    void document.fonts?.ready.then(() => {
      measureAll();
      paintNow();
    });
    const onResize = () => resize();
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', sync);
    reduce.addEventListener('change', sync);
    window.addEventListener(FIELD_EVENT, onEvent);
    sync();

    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(pending);
      raf = 0;
      api.current = null;
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', sync);
      reduce.removeEventListener('change', sync);
      window.removeEventListener(FIELD_EVENT, onEvent);
    };
  }, []);

  useEffect(() => {
    api.current?.update(slide, visit, step);
  }, [slide, visit, step]);

  return <canvas ref={ref} className="pitch-field" aria-hidden="true" />;
}
