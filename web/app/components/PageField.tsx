'use client';

/**
 * The landing page's living background: one dot field fixed behind the whole
 * page. Every section marked data-scene is a scene with its own mood
 * (data-scene-level, data-scene-tone, data-scene-fps); the one under a line
 * 55 % down the viewport is in front, and the field eases into its mood.
 *
 * A section's drawings wait at their first frame (data-play="false", see
 * components/art.css) until its top is well into view, then play once; the
 * field schedules that section's pulses and floods from the same moment, so
 * the dots answer the drawing. Scrolling back to a section that has played
 * shows its end state (no replays). The tone is mirrored on <html
 * data-tone>, which recolours the page chrome (art.css).
 */
import { useEffect, useState } from 'react';
import { Field } from './Field.tsx';
import type { FieldMood, FieldScene } from './Field.tsx';

const FIRST: FieldScene = { scope: '#hero', mood: { level: 1, tone: 0 }, visit: 'start' };

function moodOf(section: HTMLElement): FieldMood {
  const number = (value: string | undefined, fallback: number) => {
    const n = Number(value);
    return value !== undefined && Number.isFinite(n) ? n : fallback;
  };
  const fps = section.dataset.sceneFps;
  return {
    level: number(section.dataset.sceneLevel, 0.6),
    tone: number(section.dataset.sceneTone, 0),
    ...(fps ? { fps: number(fps, 60) } : {}),
  };
}

export function PageField() {
  const [scene, setScene] = useState<FieldScene>(FIRST);

  useEffect(() => {
    const sections = Array.from(document.querySelectorAll<HTMLElement>('[data-scene]'));
    const playedAt = new Map<HTMLElement, number>();
    const visits = new Map<HTMLElement, number>();
    let front: HTMLElement | null = null;

    const play = (section: HTMLElement) => {
      if (playedAt.has(section)) return;
      playedAt.set(section, performance.now());
      section.dataset.play = 'true';
    };

    const enter = (section: HTMLElement) => {
      if (section === front) return;
      if (front) delete front.dataset.front;
      front = section;
      section.dataset.front = 'true';
      play(section);
      const visit = (visits.get(section) ?? 0) + 1;
      visits.set(section, visit);
      setScene({ scope: `#${section.id}`, mood: moodOf(section), visit: `${section.id}:${visit}`, since: playedAt.get(section), settled: visit > 1 });
    };

    // A section plays once its top is above the lowest fifth of the viewport.
    const player = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) play(entry.target as HTMLElement);
      },
      { rootMargin: '0px 0px -20% 0px' },
    );
    // The section crossing a thin band 55 % down the viewport is in front.
    const picker = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) enter(entry.target as HTMLElement);
      },
      { rootMargin: '-55% 0px -44% 0px' },
    );
    for (const section of sections) {
      player.observe(section);
      picker.observe(section);
    }
    return () => {
      player.disconnect();
      picker.disconnect();
    };
  }, []);

  return (
    <Field scene={scene} onTone={(red) => (document.documentElement.dataset.tone = red ? 'red' : 'green')} className="page-field" follow pointer />
  );
}
