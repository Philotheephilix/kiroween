/**
 * Slide 4: never trust other code. Packages leave node_modules for your
 * laptop and pass a checkpoint, the Autopsy mark. Each is examined: clean
 * ones turn green and go through; the tampered one turns red, is stopped and
 * set aside, and the field heals from the checkpoint outward.
 */
import type { CSSProperties, ReactNode } from 'react';
import { CROSS_CELLS, Icon, Laptop, TICK_CELLS } from '../art.tsx';

type Pt = [number, number];

interface Geometry {
  view: string;
  source: Pt;
  start: Pt;
  gateIn: Pt;
  gateOut: Pt;
  end: Pt;
  hold: Pt;
  jail: Pt;
  /** The checkpoint arch. */
  arch: { x: number; y: number; w: number; h: number };
  mark: { x: number; y: number; size: number };
  laptop: { x: number; y: number; w: number };
  box: number;
  font: number;
  labels: { source: Pt; sourceAnchor: 'middle' | 'start'; gate: Pt; gateAnchor: 'middle' | 'start' | 'end'; laptop: Pt; monster: Pt; monsterAnchor: 'start' | 'middle' };
}

const LANDSCAPE: Geometry = {
  view: '0 0 1920 1080',
  source: [215, 580],
  start: [360, 580],
  gateIn: [905, 580],
  gateOut: [1035, 580],
  end: [1612, 560],
  hold: [970, 580],
  jail: [970, 875],
  arch: { x: 912, y: 440, w: 116, h: 280 },
  mark: { x: 970, y: 345, size: 140 },
  laptop: { x: 1640, y: 580, w: 330 },
  box: 78,
  font: 1,
  labels: {
    source: [215, 712],
    sourceAnchor: 'middle',
    gate: [970, 254],
    gateAnchor: 'middle',
    laptop: [1640, 770],
    monster: [1080, 892],
    monsterAnchor: 'start',
  },
};

const PORTRAIT: Geometry = {
  view: '0 0 600 1000',
  source: [230, 70],
  start: [230, 175],
  gateIn: [230, 400],
  gateOut: [230, 540],
  end: [230, 800],
  hold: [230, 470],
  jail: [470, 470],
  arch: { x: 160, y: 432, w: 140, h: 76 },
  mark: { x: 80, y: 470, size: 84 },
  laptop: { x: 230, y: 840, w: 230 },
  box: 60,
  font: 0.75,
  labels: {
    source: [300, 80],
    sourceAnchor: 'start',
    gate: [80, 552],
    gateAnchor: 'middle',
    laptop: [230, 975],
    monster: [470, 565],
    monsterAnchor: 'middle',
  },
};

/** Slots on a 6 s loop; the tampered body takes the second slot of the first round. */
const PERIOD = 6;
const CLEAN = [
  { name: 'react', delay: 0, still: 'past' },
  { name: 'zod', delay: 1.5 + PERIOD, still: 'hidden' },
  { name: 'is-number', delay: 3, still: 'waiting' },
  { name: 'chalk', delay: 4.5, still: 'hidden' },
] as const;
const MONSTER_DELAY = 1.5;
/** When the tampered body is stopped (ms after the slide opens): the field heals from here. */
export const SOLUTION_HEAL_AT = Math.round((MONSTER_DELAY + 2.1) * 1000);

const px = (n: number) => `${n}px`;

function Packet({ name, geo, style, className, children }: { name: string; geo: Geometry; style: CSSProperties; className: string; children?: ReactNode }) {
  const b = geo.box;
  return (
    <g className={className} style={style}>
      {/* A parcel: an isometric cube whose colour is the verdict. */}
      <g className="p4-box">
        <path className="p4-back" d={`M0 ${-b * 0.56} L${b * 0.5} ${-b * 0.29} V${b * 0.29} L0 ${b * 0.56} L${-b * 0.5} ${b * 0.29} V${-b * 0.29} Z`} />
        <path className="p4-face p4-face-top" d={`M0 ${-b * 0.56} L${b * 0.5} ${-b * 0.29} L0 ${-b * 0.02} L${-b * 0.5} ${-b * 0.29} Z`} />
        <path className="p4-face p4-face-left" d={`M${-b * 0.5} ${-b * 0.29} L0 ${-b * 0.02} V${b * 0.56} L${-b * 0.5} ${b * 0.29} Z`} />
        <path className="p4-face p4-face-right" d={`M${b * 0.5} ${-b * 0.29} L0 ${-b * 0.02} V${b * 0.56} L${b * 0.5} ${b * 0.29} Z`} />
        <path className="p4-tape" d={`M${-b * 0.25} ${-b * 0.425} L${b * 0.25} ${-b * 0.155}`} />
        {children}
      </g>
      <text className="p4-name" x={0} y={b * 0.56 + 34 * geo.font} textAnchor="middle" style={{ fontSize: 26 * geo.font }}>
        {name}
      </text>
    </g>
  );
}

export function Solution({ portrait }: { portrait: boolean }) {
  const geo = portrait ? PORTRAIT : LANDSCAPE;
  const { arch, mark, laptop, font } = geo;
  const lane = (p: Pt, q: Pt) => (portrait ? `M${p[0]} ${p[1]} V${q[1]}` : `M${p[0]} ${p[1]} H${q[0]}`);
  const vars = (still: Pt) =>
    ({
      '--ax': px(geo.start[0]),
      '--ay': px(geo.start[1]),
      '--gx': px(geo.gateIn[0]),
      '--gy': px(geo.gateIn[1]),
      '--hx': px(geo.gateOut[0]),
      '--hy': px(geo.gateOut[1]),
      '--ex': px(geo.end[0]),
      '--ey': px(geo.end[1]),
      '--mx': px(geo.hold[0]),
      '--my': px(geo.hold[1]),
      '--qx': px(geo.jail[0]),
      '--qy': px(geo.jail[1]),
      '--sx': px(still[0]),
      '--sy': px(still[1]),
    }) as CSSProperties;
  const stillAt: Record<string, Pt> = {
    past: portrait ? [geo.gateOut[0], geo.gateOut[1] + 90] : [geo.gateOut[0] + 170, geo.gateOut[1]],
    waiting: portrait ? [geo.start[0], geo.start[1] + 70] : [geo.start[0] + 200, geo.start[1]],
    hidden: geo.end,
  };
  const cell = mark.size / 5;
  const b = geo.box;

  return (
    <div className="pitch-frame p4">
      <h2 className="pitch-h" data-field="focus">
        Never trust other code.
      </h2>
      <svg
        className="pitch-art"
        viewBox={geo.view}
        role="img"
        aria-label="Packages from node_modules pass the Autopsy checkpoint on their way to your laptop: clean ones pass as ALIVE, the tampered one is stopped as a MONSTER"
      >
        <path className="p4-lane" d={lane(geo.start, geo.gateIn)} />
        <path className="p4-lane" d={lane(geo.gateOut, geo.end)} />
        <path className="p4-lane p4-lane-jail" d={portrait ? `M${arch.x + arch.w} ${geo.hold[1]} H${geo.jail[0] - b * 0.95}` : `M${geo.hold[0]} ${arch.y + arch.h} V${geo.jail[1] - b * 0.85}`} />

        <Icon name="folder" x={geo.source[0]} y={geo.source[1]} size={portrait ? 96 : 150} className="p4-source" />
        <text className="p4-label p4-mono" x={geo.labels.source[0]} y={geo.labels.source[1]} textAnchor={geo.labels.sourceAnchor} style={{ fontSize: 30 * font }}>
          node_modules
        </text>

        <Laptop x={laptop.x} y={laptop.y} w={laptop.w} prompt className="p4-laptop" />
        <text className="p4-label" x={geo.labels.laptop[0]} y={geo.labels.laptop[1]} textAnchor="middle" style={{ fontSize: 30 * font }}>
          your laptop and agent
        </text>

        <rect className="p4-jail" x={geo.jail[0] - b * 0.95} y={geo.jail[1] - b * 0.85} width={b * 1.9} height={b * 1.75 + 40 * font} rx={b * 0.3} />

        {CLEAN.map((p) => (
          <Packet key={p.name} name={p.name} geo={geo} className={`p4-packet p4-clean p4-still-${p.still}`} style={{ ...vars(stillAt[p.still]!), '--d': `${p.delay}s` } as CSSProperties}>
            <text className="p4-alive" x={0} y={-b / 2 - 16 * font} textAnchor="middle" style={{ fontSize: 22 * font }}>
              ALIVE
            </text>
          </Packet>
        ))}
        <Packet name="is-odd" geo={geo} className="p4-packet p4-monster" style={{ ...vars(geo.jail), '--d': `${MONSTER_DELAY}s` } as CSSProperties}>
          <path className="p4-stitch" d={`M${b * 0.08} ${b * 0.3} L${b * 0.42} ${b * 0.12} M${b * 0.14} ${b * 0.16} l${b * 0.06} ${b * 0.14} M${b * 0.24} ${b * 0.1} l${b * 0.06} ${b * 0.14} M${b * 0.34} ${b * 0.05} l${b * 0.06} ${b * 0.14}`} />
        </Packet>
        {/* The checkpoint, drawn over the parcels so they pass through it: an arch under the Autopsy mark. */}
        <g className="p4-gate">
          <rect className="p4-arch" x={arch.x} y={arch.y} width={arch.w} height={arch.h} rx={Math.min(arch.w, arch.h) / 2} />
          {CLEAN.map((p) => (
            <rect key={p.name} className="p4-flash" x={arch.x} y={arch.y} width={arch.w} height={arch.h} rx={Math.min(arch.w, arch.h) / 2} style={{ '--d': `${p.delay}s` } as CSSProperties} />
          ))}
          <rect className="p4-flash-red" x={arch.x} y={arch.y} width={arch.w} height={arch.h} rx={Math.min(arch.w, arch.h) / 2} style={{ '--d': `${MONSTER_DELAY}s` } as CSSProperties} />
          <g className="p4-mark" data-field="tone" data-field-tone="green" data-field-at={SOLUTION_HEAL_AT}>
            <rect className="p4-mark-tile" x={mark.x - mark.size / 2} y={mark.y - mark.size / 2} width={mark.size} height={mark.size} rx={mark.size * 0.28} />
            {Array.from({ length: 25 }, (_, k) => {
              const col = k % 5;
              const row = Math.floor(k / 5);
              const key = `${col},${row}`;
              const cx = mark.x - mark.size / 2 + cell * 0.62 + col * cell * 0.94;
              const cy = mark.y - mark.size / 2 + cell * 0.62 + row * cell * 0.94;
              const s = cell * 0.46;
              return (
                <g key={key}>
                  <rect className={TICK_CELLS.has(key) ? 'p4-dot p4-dot-tick' : 'p4-dot'} x={cx - s / 2} y={cy - s / 2} width={s} height={s} rx={s * 0.2} />
                  {CROSS_CELLS.has(key) ? <rect className="p4-dot p4-dot-cross" x={cx - s / 2} y={cy - s / 2} width={s} height={s} rx={s * 0.2} /> : null}
                </g>
              );
            })}
          </g>
          <text className="p4-label p4-gate-label" x={geo.labels.gate[0]} y={geo.labels.gate[1]} textAnchor={geo.labels.gateAnchor} style={{ fontSize: 30 * font }}>
            Autopsy
          </text>
        </g>

        <text className="p4-verdict" x={geo.labels.monster[0]} y={geo.labels.monster[1]} textAnchor={geo.labels.monsterAnchor} style={{ fontSize: 44 * font }}>
          MONSTER
        </text>
      </svg>
    </div>
  );
}
