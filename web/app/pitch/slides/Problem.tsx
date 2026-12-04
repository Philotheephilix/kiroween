'use client';

/**
 * Slide 2: the developer laptop at the centre, and the cases tied to it one
 * build step at a time, as toe tags on strings. The first one floods the
 * field red; each one spreads hot specks from where it hangs.
 */
import type { CSSProperties } from 'react';
import { Laptop } from '../art.tsx';
import { useCountUp } from '../hooks.ts';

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

function Tag({ c, i, on, geo }: { c: Case; i: number; on: boolean; geo: Geometry }) {
  const place = geo.tags[i]!;
  const { w, h, font } = geo.tag;
  const count = useCountUp(c.billions ?? 0, on, 1500, 420);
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
  const style = { '--i': i, '--ox': `${holeX}px`, '--oy': `${holeY}px` } as CSSProperties;

  return (
    <g className="p2-case" data-on={on} style={style} aria-hidden={!on}>
      <path className="p2-string" d={string} pathLength={1} />
      <g className="p2-tag">
        <g className="p2-tag-swing">
          <path className="p2-tag-body" d={outline} />
          <circle className="p2-hole-ring" cx={holeX} cy={holeY} r={17 * font + 3} />
          <circle className="p2-hole" cx={holeX} cy={holeY} r={8 * font + 2} />
          <text className="p2-name" x={textX} y={y + 62 * font + 6} style={{ fontSize: 40 * font }}>
            {c.name}
          </text>
          <text className="p2-date" x={textX} y={y + 100 * font + 8} style={{ fontSize: 25 * font }}>
            {c.date}
          </text>
          {c.billions !== undefined ? (
            <text className="p2-figure" x={textX - 3} y={y + h - 30 * font - 4} style={{ fontSize: 66 * font }}>
              <tspan className="p2-tilde">~</tspan>
              {money(count)}
            </text>
          ) : (
            <text className="p2-what" x={textX} y={y + h - 66 * font - 6} style={{ fontSize: 30 * font }}>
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
        className="p2-anchor"
        cx={x + w / 2}
        cy={y + h / 2}
        r={1}
        data-field="infect"
        data-field-key={String(i)}
        data-field-step={i + 1}
        data-field-at="500"
        data-field-size={c.spread}
      />
      {i === 0 ? <circle className="p2-anchor" cx={holeX} cy={holeY} r={1} data-field="tone" data-field-tone="red" data-field-step="1" data-field-at="420" /> : null}
    </g>
  );
}

export function Problem({ step, portrait }: { step: number; portrait: boolean }) {
  const geo = portrait ? PORTRAIT : LANDSCAPE;
  const { laptop } = geo;
  return (
    <div className="pitch-frame p2" data-step={step}>
      <h2 className="pitch-h" data-field="focus">
        The developer laptop is the attack surface.
      </h2>
      <svg className="pitch-art" viewBox={geo.view} role="img" aria-label={`A developer laptop with ${step} of 4 incidents tied to it`}>
        <g className="p2-laptop" data-hits={step}>
          <circle className="p2-glow" cx={laptop.x} cy={laptop.y} r={laptop.w * 0.62} />
          {Array.from({ length: 4 }, (_, i) => (
            <circle key={i} className="p2-hit" data-on={step > i} cx={laptop.x} cy={laptop.y} r={laptop.w * 0.5} />
          ))}
          <Laptop x={laptop.x} y={laptop.y} w={laptop.w} lines={8} red={step * 2} className="p2-lt" />
        </g>
        {CASES.map((c, i) => (
          <Tag key={c.name} c={c} i={i} on={step > i} geo={geo} />
        ))}
      </svg>
    </div>
  );
}
