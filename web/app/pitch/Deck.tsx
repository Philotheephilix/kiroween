'use client';

/**
 * The pitch deck: seven 16:9 slides over the living dot field, letterboxed to
 * any screen (portrait screens get a reflowed stage). Arrow keys, Page Up and
 * Down, Space, Enter, Backspace, Home and End, the digits 1–7, a click on
 * either half, a swipe; f toggles full screen. The URL hash names the slide,
 * so a reload stays put and back and forward work. Navigation itself is pure
 * (deck.ts); this file listens for events and draws.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { TouchEvent as ReactTouchEvent, MouseEvent as ReactMouseEvent } from 'react';
import type { DemoLine } from '../replay.ts';
import { SLIDES, START, announcement, clickCommand, fromHash, hashFor, keyCommand, parseHash, reduce, swipeCommand } from './deck.ts';
import type { DeckAction, DeckState } from './deck.ts';
import { Field } from '../components/Field.tsx';
import type { FieldMood } from '../components/Field.tsx';
import { usePortrait } from '../components/hooks.ts';
import { How } from './slides/How.tsx';
import { Live } from './slides/Live.tsx';
import type { LiveLinks, LiveRelease } from './slides/Live.tsx';
import { Lure } from './slides/Lure.tsx';
import { Problem } from './slides/Problem.tsx';
import { Solution } from './slides/Solution.tsx';
import { Title } from './slides/Title.tsx';
import { When } from './slides/When.tsx';

interface SlideProps {
  step: number;
  portrait: boolean;
  active: boolean;
}

const HINT_KEY = 'autopsy-pitch-hint-seen';

/** The dot field's mood on each slide (deck.ts SLIDES). */
const MOODS: readonly FieldMood[] = [
  { level: 1, tone: 0 }, // title: the hero at full life
  { level: 0.8, tone: 0 }, // the hacks: green until the first one lands, then it floods red
  { level: 0.85, tone: 1 }, // how they get in
  { level: 0.85, tone: 1 }, // the solution: red until the checkpoint heals it
  { level: 0.6, tone: 0 }, // how it works
  { level: 0.6, tone: 0 }, // when it checks
  { level: 0.85, tone: 0 }, // live on npm
];

type Navigate = DeckAction | { type: 'hash'; slide: number };

function deckReducer(state: DeckState, action: Navigate): DeckState {
  return action.type === 'hash' ? fromHash(state, action.slide) : reduce(state, action);
}

function toggleFullscreen() {
  const doc = document;
  if (doc.fullscreenElement) void doc.exitFullscreen?.().catch(() => undefined);
  else void doc.documentElement.requestFullscreen?.().catch(() => undefined);
}

export function Deck({ release, demo, links }: { release: LiveRelease | null; demo: DemoLine[]; links: LiveLinks }) {
  const [state, dispatch] = useReducer(deckReducer, START);
  const [visits, setVisits] = useState<number[]>(() => SLIDES.map(() => 0));
  const [mounted, setMounted] = useState(false);
  const [red, setRed] = useState(false);
  const [hint, setHint] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const portrait = usePortrait();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const lastSlide = useRef(-1);
  const [touchHint, setTouchHint] = useState(false);

  // Count each arrival on a slide: its content remounts, so its animation plays again.
  useEffect(() => {
    if (state.slide === lastSlide.current) return;
    lastSlide.current = state.slide;
    setVisits((v) => v.map((n, i) => (i === state.slide ? n + 1 : n)));
  }, [state.slide]);

  // Start where the URL says; then follow back, forward and typed hashes.
  useEffect(() => {
    const fromUrl = () => {
      const slide = parseHash(window.location.hash) ?? 0;
      dispatch({ type: 'hash', slide });
    };
    fromUrl();
    setMounted(true);
    window.addEventListener('popstate', fromUrl);
    window.addEventListener('hashchange', fromUrl);
    return () => {
      window.removeEventListener('popstate', fromUrl);
      window.removeEventListener('hashchange', fromUrl);
    };
  }, []);

  // Each new slide is a history entry; build steps are not.
  useEffect(() => {
    if (!mounted) return;
    const hash = hashFor(state.slide);
    const current = parseHash(window.location.hash);
    if (current === state.slide) return;
    if (current === null && state.slide === 0) return;
    window.history.pushState(null, '', hash);
  }, [state.slide, mounted]);

  const go = useCallback((action: DeckAction) => {
    dispatch(action);
    setHint(false);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      // Space and Enter belong to a focused control (Copy, Replay, a link, a slide dot).
      if ((event.key === ' ' || event.key === 'Enter') && target?.closest('a, button, input, textarea, select, summary, [role="button"]')) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const command = keyCommand(event.key, { ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift: event.shiftKey });
      if (!command) return;
      event.preventDefault();
      if (command.type === 'fullscreen') toggleFullscreen();
      else go(command);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // The navigation hint, once per browser.
  useEffect(() => {
    let seen = false;
    try {
      seen = window.localStorage.getItem(HINT_KEY) === '1';
      window.localStorage.setItem(HINT_KEY, '1');
    } catch {
      seen = false;
    }
    if (seen) return;
    setTouchHint(window.matchMedia('(pointer: coarse)').matches);
    setHint(true);
    const timer = window.setTimeout(() => setHint(false), 5200);
    return () => window.clearTimeout(timer);
  }, []);

  const onClick = (event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('a, button, input, pre, figure, [data-no-advance], .pitch-ui')) return;
    if (window.getSelection()?.toString()) return;
    go({ type: clickCommand(event.clientX, window.innerWidth) });
  };

  const onTouchStart = (event: ReactTouchEvent<HTMLElement>) => {
    const t = event.touches[0];
    touch.current = t && event.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchEnd = (event: ReactTouchEvent<HTMLElement>) => {
    const start = touch.current;
    const t = event.changedTouches[0];
    touch.current = null;
    if (!start || !t) return;
    const command = swipeCommand(t.clientX - start.x, t.clientY - start.y);
    if (command) go({ type: command });
  };

  const visit = visits[state.slide] ?? 0;
  const scene = useMemo(
    () => ({ scope: `[data-slide-index="${state.slide}"]`, mood: MOODS[state.slide] ?? MOODS[0]!, visit, step: state.step }),
    [state.slide, state.step, visit],
  );

  /** One slide's content; `key` remounts it on every visit so its animation replays. */
  const content = (i: number, { step, portrait: p, active }: SlideProps, key: number) => {
    switch (SLIDES[i]?.id) {
      case 'title':
        return <Title key={key} />;
      case 'problem':
        return <Problem key={key} step={step} portrait={p} />;
      case 'lure':
        return <Lure key={key} step={step} portrait={p} />;
      case 'solution':
        return <Solution key={key} portrait={p} />;
      case 'how':
        return <How key={key} portrait={p} />;
      case 'when':
        return <When key={key} portrait={p} />;
      case 'live':
        return <Live key={key} release={release} demo={demo} links={links} active={active} />;
      default:
        return null;
    }
  };

  return (
    <div
      className="pitch"
      data-tone={red ? 'red' : 'green'}
      data-mounted={mounted}
      onClick={onClick}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <Field scene={scene} onTone={setRed} className="pitch-field" pointer />
      <main className="pitch-stage" aria-roledescription="slide deck" aria-label="Autopsy pitch">
        {SLIDES.map((meta, i) => {
          const active = i === state.slide;
          return (
            <section
              key={meta.id}
              className="pitch-slide"
              data-slide-index={i}
              data-active={active}
              role="region"
              aria-roledescription="slide"
              aria-label={`${i + 1} of ${SLIDES.length}: ${meta.title}`}
              aria-hidden={!active}
              inert={!active}
            >
              {content(i, { step: active ? state.step : meta.steps, portrait, active }, visits[i] ?? 0)}
            </section>
          );
        })}
      </main>

      <div className="pitch-ui">
        <p className="pitch-hint" data-on={hint} aria-hidden="true">
          {touchHint ? 'Swipe or tap the edges to navigate' : '← → to navigate'}
        </p>
        <nav className="pitch-progress" aria-label="Slides">
          <ol>
            {SLIDES.map((meta, i) => (
              <li key={meta.id}>
                <button
                  type="button"
                  className="pitch-dot"
                  aria-label={`Slide ${i + 1}: ${meta.title}`}
                  aria-current={i === state.slide ? 'step' : undefined}
                  onClick={() => go({ type: 'goto', slide: i })}
                >
                  {meta.steps > 0 && i === state.slide ? (
                    <span className="pitch-dot-fill" style={{ width: `${((state.step + 1) / (meta.steps + 1)) * 100}%` }} />
                  ) : null}
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <button
          type="button"
          className="pitch-fs"
          onClick={toggleFullscreen}
          aria-label={fullscreen ? 'Leave full screen (f)' : 'Full screen (f)'}
          aria-pressed={fullscreen}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            {fullscreen ? (
              <path d="M6 2.5V6H2.5M10 2.5V6h3.5M6 13.5V10H2.5M10 13.5V10h3.5" />
            ) : (
              <path d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10" />
            )}
          </svg>
        </button>
      </div>

      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {mounted ? announcement(state) : ''}
      </p>
    </div>
  );
}
