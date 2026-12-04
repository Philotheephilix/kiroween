'use client';

/**
 * The developer laptop at the centre, and the cases tied to it as toe tags on
 * strings: one build step at a time in the deck (slide 2), or one after another
 * by themselves on the landing page (`auto`, ms between tags). The first one
 * floods the field red; each one spreads hot specks from where it hangs.
 * Only these researched facts; Binance's vector is undisclosed, so it is
 * never attributed to npm.
 */
import { useRef } from 'react';
import type { CSSProperties } from 'react';
import { Laptop } from '../art.tsx';
import { useCountUp, usePlaying } from '../hooks.ts';

interface Case {
  name: string;
  date: string;
  /** A dollar figure (billions), counted up… */
  billions?: number;
  /** …or what happened, in at most two short lines. */
  what?: [string, string];
  /** Share of the screen diagonal its specks spread over. */
  spread: number;
}

const CASES: Case[] = [
  { name: 'Binance', date: 'Oct 29, 2026', billions: 6.3, spread: 0.42 },
  { name: 'Bybit', date: 'Feb 21, 2025', billions: 1.5, spread: 0.3 },
  { name: 'Nx s1ngularity', date: 'Aug 26, 2025', what: ['postinstall stole', 'keys and wallets'], spread: 0.28 },
  { name: 'Shai-Hulud', date: 'Sep–Nov 2025', what: ['npm worm in', '500+ packages'], spread: 0.34 },
];

interface Geometry {
  view: string;
  laptop: { x: number; y: number; w: number };
  tag: { w: number; h: number; font: number };
  /** Top-left corner of each tag, and which end its hole is on. */
  tags: { x: number; y: number; hole: 'left' | 'right'; to: [number, number] }[];
}

const LANDSCAPE: Geometry = {
  view: '0 0 1920 1080',
  laptop: { x: 960, y: 640, w: 500 },
  tag: { w: 430, h: 220, font: 1 },
  tags: [
    { x: 150, y: 292, hole: 'right', to: [705, 520] },
    { x: 150, y: 690, hole: 'right', to: [705, 720] },
    { x: 1340, y: 292, hole: 'left', to: [1215, 520] },
    { x: 1340, y: 690, hole: 'left', to: [1215, 720] },
  ],
};

const PORTRAIT: Geometry = {
  view: '0 0 600 1000',
  laptop: { x: 300, y: 190, w: 330 },
  tag: { w: 275, h: 205, font: 0.7 },
  tags: [
    { x: 16, y: 430, hole: 'right', to: [230, 300] },
    { x: 16, y: 700, hole: 'right', to: [250, 312] },
    { x: 309, y: 430, hole: 'left', to: [370, 300] },
    { x: 309, y: 700, hole: 'left', to: [350, 312] },
  ],
};

function money(value: number): string {
  return `$${value.toFixed(1)}B`;
}

/** What the tags say, for readers of the picture as a whole. */
const SUMMARY =
  'A developer laptop with four incidents tied to it: Binance, October 29, 2026, about 6.3 billion dollars; Bybit, February 21, 2025, about 1.5 billion dollars; Nx s1ngularity, August 26, 2025, a postinstall script stole keys and wallets; Shai-Hulud, September to November 2025, an npm worm in more than 500 packages';

function Tag({
  c,
  i,
  on,
  geo,
  delay,
  auto,
  playing,
}: {
  c: Case;
  i: number;
  on: boolean;
  geo: Geometry;
  delay: number;
  auto: boolean;
  playing: boolean;
}) {
  const place = geo.tags[i]!;
  const { w, h, font } = geo.tag;
  const count = useCountUp(c.billions ?? 0, on && playing, 1500, 420 + delay);
  const { x, y } = place;
  const notch = 34 * font + 6;
  const holeX = place.hole === 'right' ? x + w - notch * 0.95 : x + notch * 0.95;
  const holeY = y + h / 2;
  // The tag's outline: the hole end is chamfered, like a shipping or toe tag.
  const outline =
    place.hole === 'right'
      ? `M${x + 14} ${y} H${x + w - notch} L${x + w} ${y + notch} V${y + h - notch} L${x + w - notch} ${y + h} H${x + 14} Q${x} ${y + h} ${x} ${y + h - 14} V${y + 14} Q${x} ${y} ${x + 14} ${y} Z`
      : `M${x + notch} ${y} H${x + w - 14} Q${x + w} ${y} ${x + w} ${y + 14} V${y + h - 14} Q${x + w} ${y + h} ${x + w - 14} ${y + h} H${x + notch} L${x} ${y + h - notch} V${y + notch} Z`;
  const textX = place.hole === 'right' ? x + 34 * font + 4 : x + notch + 36 * font;
  const [toX, toY] = place.to;
  const sag = Math.abs(toX - holeX) * 0.18 + 30;
  const string = `M${holeX} ${holeY} C${holeX + (toX - holeX) * 0.4} ${holeY + sag} ${toX - (toX - holeX) * 0.3} ${toY + sag * 0.5} ${toX} ${toY}`;
  const style = { '--i': i, '--ox': `${holeX}px`, '--oy': `${holeY}px`, '--tag-delay': `${delay}ms` } as CSSProperties;
  // In the deck a tag arms with its build step; on the landing page it simply waits its turn.
  const armed = auto ? 0 : i + 1;

  return (
    <g className="tag-case" data-on={on} style={style} aria-hidden={!on}>
      <path className="tag-string" d={string} pathLength={1} />
      <g className="tag-tag">
        <g className="tag-tag-swing">
          <path className="tag-tag-body" d={outline} />
          <circle className="tag-hole-ring" cx={holeX} cy={holeY} r={17 * font + 3} />
          <circle className="tag-hole" cx={holeX} cy={holeY} r={8 * font + 2} />
          <text className="tag-name" x={textX} y={y + 62 * font + 6} style={{ fontSize: 40 * font }}>
            {c.name}
          </text>
          <text className="tag-date" x={textX} y={y + 100 * font + 8} style={{ fontSize: 25 * font }}>
            {c.date}
          </text>
          {c.billions !== undefined ? (
            <text className="tag-figure" x={textX - 3} y={y + h - 30 * font - 4} style={{ fontSize: 66 * font }}>
              <tspan className="tag-tilde">~</tspan>
              {money(count)}
            </text>
          ) : (
            <text className="tag-what" x={textX} y={y + h - 66 * font - 6} style={{ fontSize: 30 * font }}>
              <tspan x={textX}>{c.what?.[0]}</tspan>
              <tspan x={textX} dy={36 * font + 2}>
                {c.what?.[1]}
              </tspan>
            </text>
          )}
        </g>
      </g>
      {/* Where the field reacts: the first case floods it red; every case spreads specks. */}
      <circle
        className="field-anchor"
        cx={x + w / 2}
        cy={y + h / 2}
        r={1}
        data-field="infect"
        data-field-key={String(i)}
        data-field-step={armed}
        data-field-at={500 + delay}
        data-field-size={c.spread}
      />
      {i === 0 ? (
        <circle
          className="field-anchor"
          cx={holeX}
          cy={holeY}
          r={1}
          data-field="tone"
          data-field-tone="red"
          data-field-step={armed}
          data-field-at={420 + delay}
        />
      ) : null}
    </g>
  );
}

export function CaseTags({
  step,
  portrait,
  auto = 0,
  className = 'pitch-art',
  view,
}: {
  step: number;
  portrait: boolean;
  /** Landing page: every tag, each this many ms after the one before. */
  auto?: number;
  className?: string;
  view?: string;
}) {
  const geo = portrait ? PORTRAIT : LANDSCAPE;
  const { laptop } = geo;
  const ref = useRef<SVGSVGElement>(null);
  const playing = usePlaying(ref);
  const shown = auto > 0 ? CASES.length : step;
  return (
    <svg
      ref={ref}
      className={`art ${className}${auto > 0 ? ' tag-auto' : ''}`}
      viewBox={view ?? geo.view}
      role="img"
      aria-label={auto > 0 ? SUMMARY : `A developer laptop with ${step} of 4 incidents tied to it`}
    >
      <g className="tag-laptop" data-hits={shown}>
        <circle className="tag-glow" cx={laptop.x} cy={laptop.y} r={laptop.w * 0.62} />
        {Array.from({ length: 4 }, (_, i) => (
          <circle
            key={i}
            className="tag-hit"
            data-on={shown > i}
            cx={laptop.x}
            cy={laptop.y}
            r={laptop.w * 0.5}
            style={{ '--tag-delay': `${i * auto}ms` } as CSSProperties}
          />
        ))}
        <Laptop x={laptop.x} y={laptop.y} w={laptop.w} lines={8} red={shown * 2} className="tag-lt" />
      </g>
      {CASES.map((c, i) => (
        <Tag key={c.name} c={c} i={i} on={shown > i} geo={geo} delay={i * auto} auto={auto > 0} playing={playing} />
      ))}
    </svg>
  );
}
