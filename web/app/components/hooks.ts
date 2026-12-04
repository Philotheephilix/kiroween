'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';

function media(query: string) {
  return {
    subscribe(change: () => void) {
      const list = window.matchMedia(query);
      list.addEventListener('change', change);
      return () => list.removeEventListener('change', change);
    },
    snapshot: () => window.matchMedia(query).matches,
  };
}

const PORTRAIT = media('(max-aspect-ratio: 1/1)');
const REDUCED = media('(prefers-reduced-motion: reduce)');

/** True on a portrait screen, where the diagrams run top to bottom. The server renders landscape. */
export function usePortrait(): boolean {
  return useSyncExternalStore(PORTRAIT.subscribe, PORTRAIT.snapshot, () => false);
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(REDUCED.subscribe, REDUCED.snapshot, () => false);
}

/**
 * Counts from 0 up to `target` over `duration` ms, starting `delay` ms after `run` turns true.
 * Renders the target on the server, with reduced motion, and while `run` is false.
 */
export function useCountUp(target: number, run: boolean, duration = 1400, delay = 0): number {
  const reduce = useReducedMotion();
  const [value, setValue] = useState(target);
  useEffect(() => {
    if (!run || reduce) {
      setValue(target);
      return;
    }
    setValue(0);
    let raf = 0;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now + delay;
      const p = Math.max(0, Math.min(1, (now - start) / duration));
      setValue(target * (1 - (1 - p) ** 3));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, run, duration, delay, reduce]);
  return value;
}

/**
 * False while the element sits inside [data-play="false"] (a landing section not yet scrolled into
 * view), true once it plays or when there is no such ancestor (the deck).
 */
export function usePlaying(ref: RefObject<Element | null>): boolean {
  const [playing, setPlaying] = useState(true);
  useEffect(() => {
    const host = ref.current?.closest('[data-play]');
    if (!host) return;
    const read = () => setPlaying(host.getAttribute('data-play') !== 'false');
    read();
    const watcher = new MutationObserver(read);
    watcher.observe(host, { attributes: true, attributeFilter: ['data-play'] });
    return () => watcher.disconnect();
  }, [ref]);
  return playing;
}
