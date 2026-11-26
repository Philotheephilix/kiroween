'use client';

/**
 * The hero's field: an 11 px dot matrix in four greens, moved by two slow sine
 * waves, dimmed in a soft ellipse behind the hero text, and rippled by the
 * pointer. It fills its positioned parent and never affects layout.
 *
 * Cost control: the waves are separable, so each frame computes one sine per
 * column, one per row and one per diagonal instead of one per dot; the bitmap
 * is capped at 2x device pixels; frames are capped at 30 fps on small screens;
 * drawing stops while the hero is off screen or the tab is hidden. With
 * reduced motion it paints one still frame and has no ripples.
 */
import { useEffect, useRef } from 'react';

const SPACING = 11;
const DOT = 2;
const BACKGROUND = '#14281d';
const TIERS = ['#2a4e37', '#447654', '#68ac7b', '#b0e6bc'];
const RIPPLE_SPEED = 0.21; // px per ms (3.5 px per frame at 60 fps)
const RIPPLE_MAX = 160;
const RIPPLE_BAND = 18;
const RIPPLE_GAP_MS = 90;
const RIPPLE_LIMIT = 6;
const STILL_TIME = 2600;

interface Ripple {
  x: number;
  y: number;
  born: number;
}

export function DotMatrix({ focus }: { focus?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext('2d', { alpha: false });
    if (!canvas || !host || !ctx) return;

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0;
    let height = 0;
    let cols = 0;
    let rows = 0;
    let frameGap = 1000 / 60;
    let dim = new Float32Array(0);
    let boost = new Float32Array(0);
    let tier = new Uint8Array(0);
    let colWave = new Float32Array(0);
    let rowWave = new Float32Array(0);
    let diagWave = new Float32Array(0);
    const ripples: Ripple[] = [];
    let raf = 0;
    let last = 0;
    let onScreen = true;
    let lastRipple = { at: 0, x: -1e3, y: -1e3 };

    /** 0.4 inside the text's ellipse, easing to 1 outside it. */
    const measureFocus = () => {
      dim = new Float32Array(cols * rows).fill(1);
      const target = focus ? host.querySelector<HTMLElement>(focus) : null;
      if (!target) return;
      const box = target.getBoundingClientRect();
      const origin = host.getBoundingClientRect();
      const cx = box.left - origin.left + box.width / 2;
      const cy = box.top - origin.top + box.height / 2;
      const rx = Math.max(box.width / 2 + 40, 120);
      const ry = Math.max(box.height / 2 + 36, 90);
      for (let r = 0; r < rows; r++) {
        const dy = (r * SPACING + SPACING / 2 - cy) / ry;
        for (let c = 0; c < cols; c++) {
          const dx = (c * SPACING + SPACING / 2 - cx) / rx;
          const d = Math.sqrt(dx * dx + dy * dy);
          const t = Math.min(1, Math.max(0, (d - 0.85) / 0.45));
          dim[r * cols + c] = 0.4 + 0.6 * t * t * (3 - 2 * t);
        }
      }
    };

    const resize = () => {
      width = host.clientWidth;
      height = host.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(width / SPACING);
      rows = Math.ceil(height / SPACING);
      boost = new Float32Array(cols * rows);
      tier = new Uint8Array(cols * rows);
      colWave = new Float32Array(cols);
      rowWave = new Float32Array(rows);
      diagWave = new Float32Array(cols + rows);
      frameGap = width < 768 ? 1000 / 30 : 1000 / 60;
      measureFocus();
      draw(reduce.matches ? STILL_TIME : performance.now());
    };

    const draw = (now: number) => {
      const time = now * 0.0012;
      for (let c = 0; c < cols; c++) colWave[c] = Math.sin(c * 0.07 + time);
      for (let r = 0; r < rows; r++) rowWave[r] = Math.cos(r * 0.07 + time * 0.7);
      for (let k = 0; k < cols + rows; k++) diagWave[k] = Math.sin(k * 0.04 - time * 1.1);

      // Ripples touch only the dots inside their own box.
      boost.fill(0);
      for (let i = ripples.length - 1; i >= 0; i--) {
        const ripple = ripples[i]!;
        const radius = (now - ripple.born) * RIPPLE_SPEED;
        if (radius > RIPPLE_MAX) {
          ripples.splice(i, 1);
          continue;
        }
        const reach = radius + RIPPLE_BAND;
        const c0 = Math.max(0, Math.floor((ripple.x - reach) / SPACING));
        const c1 = Math.min(cols - 1, Math.ceil((ripple.x + reach) / SPACING));
        const r0 = Math.max(0, Math.floor((ripple.y - reach) / SPACING));
        const r1 = Math.min(rows - 1, Math.ceil((ripple.y + reach) / SPACING));
        for (let r = r0; r <= r1; r++) {
          const dy = r * SPACING + SPACING / 2 - ripple.y;
          for (let c = c0; c <= c1; c++) {
            const dx = c * SPACING + SPACING / 2 - ripple.x;
            if (Math.abs(Math.sqrt(dx * dx + dy * dy) - radius) < RIPPLE_BAND) boost[r * cols + c] = 0.4;
          }
        }
      }

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const val = Math.min(1, ((colWave[c]! * rowWave[r]! + diagWave[c + r]! + 2) / 4) * dim[i]! + boost[i]!);
          tier[i] = Math.min(TIERS.length - 1, Math.floor(val * TIERS.length));
        }
      }

      ctx.fillStyle = BACKGROUND;
      ctx.fillRect(0, 0, width, height);
      for (let t = 0; t < TIERS.length; t++) {
        ctx.fillStyle = TIERS[t]!;
        for (let r = 0; r < rows; r++) {
          const y = r * SPACING + SPACING / 2 - DOT / 2;
          for (let c = 0; c < cols; c++) {
            if (tier[r * cols + c] === t) ctx.fillRect(c * SPACING + SPACING / 2 - DOT / 2, y, DOT, DOT);
          }
        }
      }
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < frameGap - 1) return;
      last = now;
      draw(now);
    };

    const running = () => raf !== 0;
    const sync = () => {
      const should = onScreen && !document.hidden && !reduce.matches;
      if (should && !running()) raf = requestAnimationFrame(loop);
      if (!should && running()) {
        cancelAnimationFrame(raf);
        raf = 0;
        ripples.length = 0;
        if (reduce.matches) draw(STILL_TIME);
      }
    };

    const spawn = (event: PointerEvent) => {
      if (!running()) return;
      const now = performance.now();
      const box = host.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      const moved = Math.hypot(x - lastRipple.x, y - lastRipple.y);
      if (event.type === 'pointermove' && (now - lastRipple.at < RIPPLE_GAP_MS || moved < 24)) return;
      lastRipple = { at: now, x, y };
      if (ripples.length >= RIPPLE_LIMIT) ripples.shift();
      ripples.push({ x, y, born: now });
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') spawn(event);
    };

    resize();
    canvas.dataset.ready = 'true';
    // The text box moves once the web fonts arrive; dim behind where it ends up.
    void document.fonts?.ready.then(() => {
      measureFocus();
      if (reduce.matches) draw(STILL_TIME);
    });

    const resizer = new ResizeObserver(() => resize());
    resizer.observe(host);
    const watcher = new IntersectionObserver((entries) => {
      onScreen = entries.some((entry) => entry.isIntersecting);
      sync();
    });
    watcher.observe(host);
    document.addEventListener('visibilitychange', sync);
    reduce.addEventListener('change', sync);
    host.addEventListener('pointermove', onMove, { passive: true });
    host.addEventListener('pointerdown', spawn, { passive: true });
    sync();

    return () => {
      cancelAnimationFrame(raf);
      raf = 0;
      resizer.disconnect();
      watcher.disconnect();
      document.removeEventListener('visibilitychange', sync);
      reduce.removeEventListener('change', sync);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerdown', spawn);
    };
  }, [focus]);

  return <canvas ref={ref} className="matrix" aria-hidden="true" />;
}
