'use client';

/**
 * Replays a recorded terminal run (app/demo-run.json): commands are typed,
 * output streams in, SGR colours become spans, and the organ lights below the
 * screen follow the patient on the table. The setup and the clean scan (the
 * prologue) are shown at once as already printed; the replay types from the
 * tamper on. The server renders the final frame; with reduced motion it stays
 * that way (Replay still works on request). The hero's "Watch it catch a
 * tamper" button asks for a replay with the REPLAY_EVENT window event.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { ORGAN_KEYS, ORGAN_LABELS, advance, endOf, lightsAfter, prologueEnd, startOf } from '../replay.ts';
import type { Cursor, DemoLine, Lamp, Verdict } from '../replay.ts';
import { Glyph } from './glyphs.tsx';
import { CommandLine, TermLine } from './TermLine.tsx';

type Phase = 'static' | 'ready' | 'playing' | 'paused' | 'done';

/** Dispatched on window to replay the terminal from the tamper (see ReplayButton). */
export const REPLAY_EVENT = 'depguard:replay';

interface TerminalProps {
  /** id of the figure, a target for in-page links. */
  id?: string;
  lines: DemoLine[];
  /** Shown in the title bar, e.g. "~/depguard-demo". */
  title: string;
  /** Accessible name of the screen. */
  label: string;
  caption: ReactNode;
}

const LAMP_MARK: Partial<Record<Lamp, string>> = { alive: '✓', monster: '✗' };
const LAMP_WORD: Record<Lamp, string> = { idle: 'idle', pending: 'examining', alive: 'passes', monster: 'condemns', abstain: 'abstains' };
const VERDICT_MARK: Record<Verdict, string> = { ALIVE: '✓', MONSTER: '☠', UNKNOWN: '?' };

export function Terminal({ id, lines, title, label, caption }: TerminalProps) {
  const [phase, setPhase] = useState<Phase>('static');
  const [cursor, setCursor] = useState<Cursor>(() => endOf(lines));
  const frame = useRef<HTMLElement>(null);
  const screen = useRef<HTMLPreElement>(null);

  // Hydrated: show the prologue and play from the tamper once the terminal is in view, unless motion is reduced.
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setPhase('done');
      return;
    }
    setCursor(startOf(lines));
    setPhase('ready');
    const target = frame.current;
    if (!target || typeof IntersectionObserver === 'undefined') {
      setPhase('playing');
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setPhase((current) => (current === 'ready' ? 'playing' : current));
        observer.disconnect();
      },
      { threshold: 0.3 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [lines]);

  // A replay asked for from elsewhere on the page (the hero's primary button).
  useEffect(() => {
    const replay = () => {
      setCursor(startOf(lines));
      setPhase('playing');
    };
    window.addEventListener(REPLAY_EVENT, replay);
    return () => window.removeEventListener(REPLAY_EVENT, replay);
  }, [lines]);

  useEffect(() => {
    if (phase !== 'playing') return;
    const step = advance(lines, cursor);
    if (!step) {
      setPhase('done');
      return;
    }
    const timer = window.setTimeout(() => setCursor(step.next), step.delay);
    return () => window.clearTimeout(timer);
  }, [phase, cursor, lines]);

  // Follow the newest line, as a terminal does. The finished frame stays put so it can be scrolled.
  useLayoutEffect(() => {
    const el = screen.current;
    if (el && phase !== 'static') el.scrollTop = el.scrollHeight;
  }, [cursor, phase]);

  const lights = useMemo(() => lightsAfter(lines, cursor.line), [lines, cursor.line]);
  const rendered = useMemo(
    () => lines.map((line, i) => (line.kind === 'cmd' ? <CommandLine key={i} text={line.text} /> : <TermLine key={i} text={line.text} />)),
    [lines],
  );
  const prologue = useMemo(() => prologueEnd(lines), [lines]);

  const current = lines[cursor.line];
  const typing = current?.kind === 'cmd' && cursor.typed > 0 ? current.text.slice(0, cursor.typed) : null;
  const finished = phase === 'static' || phase === 'done';
  const running = phase === 'playing' || phase === 'paused';

  const toggle = () => {
    if (phase === 'playing') setPhase('paused');
    else if (phase === 'paused' || phase === 'ready') setPhase('playing');
    else {
      setCursor(startOf(lines));
      setPhase('playing');
    }
  };
  const skip = () => {
    setCursor(endOf(lines));
    setPhase('done');
  };

  const toggleLabel = phase === 'playing' ? 'Pause' : phase === 'paused' ? 'Resume' : phase === 'ready' ? 'Play' : 'Replay';

  return (
    <figure className="term" id={id} data-phase={phase} ref={frame}>
      <div className="term-frame">
        <div className="term-bar">
          <p className="term-title">
            <span className="term-fig">Fig. 1</span>
            <span className="term-path">{title}</span>
          </p>
          <div className="term-controls">
            {running ? (
              <button type="button" className="term-btn" onClick={skip}>
                Skip
              </button>
            ) : null}
            <button type="button" className="term-btn" onClick={toggle} aria-label={`${toggleLabel} the recorded run`}>
              <span aria-hidden="true" className={`term-icon term-icon-${toggleLabel.toLowerCase()}`} />
              {toggleLabel}
            </button>
          </div>
        </div>

        <pre className="term-screen" ref={screen} tabIndex={0} role="region" aria-label={label} aria-busy={running}>
          <code>
            {/* Two groups, so the server-rendered frame can show only the prologue until the replay takes over (globals.css). */}
            <span className="term-prologue">{rendered.slice(0, Math.min(cursor.line, prologue))}</span>
            <span className="term-act">{rendered.slice(prologue, cursor.line)}</span>
            {typing !== null ? <CommandLine text={typing} caret={phase === 'playing' || phase === 'paused'} /> : null}
            {typing === null && (phase === 'ready' || (running && current?.kind === 'cmd')) ? <CommandLine text="" caret /> : null}
            {finished ? <CommandLine text="" caret /> : null}
          </code>
        </pre>

        <div className="lamps" data-scanning={lights.scanning}>
          <p className="lamps-table">
            <span className="lamps-label">On the table</span>
            <span className="lamps-patient">{lights.patient ?? (lights.scanning ? 'examining…' : 'empty')}</span>
          </p>
          <ol className="lamp-row" aria-label="Organ lights">
            {ORGAN_KEYS.map((organ, i) => {
              const state = lights.organs[organ];
              const mark = LAMP_MARK[state.lamp];
              return (
                <li key={organ} className="lamp" data-lamp={state.lamp} style={{ '--i': i } as CSSProperties}>
                  <span className="bulb" key={state.beat} aria-hidden="true">
                    {mark ? <Glyph char={mark} /> : null}
                  </span>
                  <span className="lamp-name">{ORGAN_LABELS[organ]}</span>
                  <span className="sr-only">: {LAMP_WORD[state.lamp]}</span>
                </li>
              );
            })}
          </ol>
          <p className="lamps-verdict" data-verdict={lights.verdict ?? 'none'}>
            <span className="lamps-label">Scan verdict</span>
            <span className="verdict-word" key={lights.verdict ?? 'none'}>
              {lights.verdict ? (
                <>
                  <Glyph char={VERDICT_MARK[lights.verdict]} /> {lights.verdict}
                </>
              ) : lights.scanning ? (
                'pending'
              ) : (
                '—'
              )}
            </span>
          </p>
        </div>
      </div>
      <figcaption className="term-caption">{caption}</figcaption>
    </figure>
  );
}
