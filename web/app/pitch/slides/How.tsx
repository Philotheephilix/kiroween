/**
 * Slide 5: how a scan works, as the real sequence. The pipeline draws itself
 * stage by stage and the four organ lamps light like the CLI's; then a body
 * keeps travelling through it, alternately condemned (MONSTER, the field
 * flushes red) and cleared (ALIVE).
 */
import type { CSSProperties } from 'react';
import { ORGAN_PATHS } from '../../components/icons.tsx';
import { Icon } from '../art.tsx';
import type { IconName } from '../art.tsx';

const STAGES: { n: number; title: string; source: string; icon: IconName }[] = [
  { n: 1, title: 'Lockfile', source: 'package-lock.json', icon: 'lockfile' },
  { n: 2, title: 'Reanimate', source: 'npm cache, registry', icon: 'reanimate' },
  { n: 3, title: 'Census', source: 'node_modules/', icon: 'census' },
];
const ORGANS = ['byte-diff', 'script-sniffer', 'provenance', 'graph-drift'] as const;

/** When each part lights on the way in (ms); the field pulses there at the same moments. */
export const HOW_TIMES = { stages: [0, 700, 1400], organs: [2100, 2250, 2400, 2550], verdict: 3300, loop: 4200, loopLength: 16000 };
const MONSTER_AT = HOW_TIMES.loop + 3400;
const CLEAR_AT = HOW_TIMES.loop + 6400;

interface Geometry {
  view: string;
  stages: [number, number][];
  r: number;
  organs: [number, number][];
  lampR: number;
  names: (x: number, y: number) => [number, number];
  titles: [number, number][];
  sourceAt: (x: number, y: number) => { x: number; y: number; anchor: 'middle' | 'start' };
  alive: { x: number; y: number; w: number; h: number };
  monster: { x: number; y: number; w: number; h: number };
  main: string;
  fanOut: string[];
  fanIn: string[];
  toAlive: string;
  toMonster: string;
  font: number;
  portrait: boolean;
}

const LANDSCAPE: Geometry = (() => {
  const y = 640;
  const xs = [200, 540, 880];
  const r = 74;
  const organs: [number, number][] = [-132, -44, 44, 132].map((dy) => [1195, y + dy]);
  const alive = { x: 1590, y: y - 104, w: 220, h: 84 };
  const monster = { x: 1575, y: y + 20, w: 250, h: 84 };
  return {
    view: '0 0 1920 1080',
    stages: xs.map((x) => [x, y] as [number, number]),
    r,
    organs,
    lampR: 32,
    names: (x, oy) => [x + 48, oy + 9],
    titles: [
      [200, 440],
      [540, 440],
      [880, 440],
      [1312, 440],
      [1700, 440],
    ],
    sourceAt: (x, sy) => ({ x, y: sy + 134, anchor: 'middle' }),
    alive,
    monster,
    main: `M${xs[0]! + r} ${y} H${xs[2]! - r}`,
    fanOut: organs.map(([ox, oy]) => `M${xs[2]! + r} ${y} C${1050} ${y} ${1060} ${oy} ${ox - 32 - 8} ${oy}`),
    fanIn: organs.map(([, oy]) => `M${1482} ${oy} C${1515} ${oy} ${1515} ${y} ${1542} ${y}`),
    toAlive: `M1542 ${y} C1562 ${y} 1562 ${alive.y + alive.h / 2} ${alive.x} ${alive.y + alive.h / 2}`,
    toMonster: `M1542 ${y} C1562 ${y} 1562 ${monster.y + monster.h / 2} ${monster.x} ${monster.y + monster.h / 2}`,
    font: 1,
    portrait: false,
  };
})();

const PORTRAIT: Geometry = (() => {
  const x = 96;
  const organs: [number, number][] = [536, 604, 672, 740].map((oy) => [x, oy]);
  return {
    view: '0 0 600 1000',
    stages: [
      [x, 70],
      [x, 230],
      [x, 390],
    ],
    r: 50,
    organs,
    lampR: 22,
    names: (ox, oy) => [ox + 44, oy + 8],
    titles: [
      [176, 62],
      [176, 222],
      [176, 382],
      [176, 504],
      [176, 840],
    ],
    sourceAt: (_x, sy) => ({ x: 176, y: sy + 30, anchor: 'start' }),
    alive: { x: 60, y: 870, w: 190, h: 70 },
    monster: { x: 270, y: 870, w: 220, h: 70 },
    main: `M${x} ${70 + 50} V${790}`,
    fanOut: [],
    fanIn: [],
    toAlive: `M${x} 790 V${870}`,
    toMonster: `M${x} 790 V820 H${380} V870`,
    font: 0.72,
    portrait: true,
  };
})();

export function How({ portrait }: { portrait: boolean }) {
  const geo = portrait ? PORTRAIT : LANDSCAPE;
  const { r, font } = geo;
  const titleSize = portrait ? 30 : 36;
  return (
    <div className="pitch-frame p5">
      <h2 className="pitch-h" data-field="focus">
        Every package, rebuilt and examined.
      </h2>
      <svg
        className="pitch-art"
        viewBox={geo.view}
        role="img"
        aria-label="Lockfile, then reanimate the published body from the npm cache or registry, then a census of node_modules, then four organs examine each body, then the verdict: ALIVE or MONSTER"
      >
        {/* Wires, drawn in order. */}
        <path className="p5-wire" d={geo.main} pathLength={1} style={{ '--at': '200ms', '--len': '1200ms' } as CSSProperties} />
        {geo.fanOut.map((d, k) => (
          <path key={`o${k}`} className="p5-wire" d={d} pathLength={1} style={{ '--at': `${1600 + k * 60}ms`, '--len': '500ms' } as CSSProperties} />
        ))}
        {geo.fanIn.map((d, k) => (
          <path key={`i${k}`} className="p5-wire" d={d} pathLength={1} style={{ '--at': `${2700 + k * 60}ms`, '--len': '450ms' } as CSSProperties} />
        ))}
        <path className="p5-wire" d={geo.toAlive} pathLength={1} style={{ '--at': '3100ms', '--len': '250ms' } as CSSProperties} />
        <path className="p5-wire p5-wire-monster" d={geo.toMonster} pathLength={1} style={{ '--at': '3100ms', '--len': '250ms' } as CSSProperties} />

        {/* The body travelling through, after the pipeline has drawn itself. */}
        <path className="p5-comet p5-comet-main" d={geo.main} pathLength={100} />
        {geo.fanOut.map((d, k) => (
          <path key={`co${k}`} className="p5-comet p5-comet-fan" d={d} pathLength={100} />
        ))}
        {geo.fanIn.map((d, k) => (
          <path key={`ci${k}`} className="p5-comet p5-comet-in" d={d} pathLength={100} />
        ))}

        {STAGES.map((stage, k) => {
          const [x, y] = geo.stages[k]!;
          const src = geo.sourceAt(x, y);
          return (
            <g key={stage.title} className="p5-stage" style={{ '--at': `${HOW_TIMES.stages[k]}ms` } as CSSProperties}>
              <circle className="p5-node" cx={x} cy={y} r={r} />
              <Icon name={stage.icon} x={x} y={y} size={r * 1.05} className={stage.icon === 'reanimate' ? 'p5-icon p5-bolt' : 'p5-icon'} />
              <circle className="p2-anchor" cx={x} cy={y} r={1} data-field="pulse" data-field-tone="life" data-field-at={HOW_TIMES.stages[k]} />
              <text className="p5-source" x={src.x} y={src.y} textAnchor={src.anchor} style={{ fontSize: portrait ? 22 : 25 }}>
                {stage.source}
              </text>
            </g>
          );
        })}

        {ORGANS.map((organ, k) => {
          const [x, y] = geo.organs[k]!;
          const [nx, ny] = geo.names(x, y);
          const s = geo.lampR * 1.15;
          return (
            <g key={organ} className="p5-organ" data-organ={organ} style={{ '--at': `${HOW_TIMES.organs[k]}ms`, '--k': k } as CSSProperties}>
              <circle className="p5-lamp" cx={x} cy={y} r={geo.lampR} />
              <g transform={`translate(${x - s / 2} ${y - s / 2}) scale(${s / 24})`} className="p5-organ-icon">
                <g fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
                  {ORGAN_PATHS[organ]}
                </g>
              </g>
              <text className="p5-organ-name" x={nx} y={ny} style={{ fontSize: 28 * (portrait ? 0.86 : 1) }}>
                {organ}
              </text>
            </g>
          );
        })}
        <circle className="p2-anchor" cx={geo.organs[1]![0]} cy={(geo.organs[1]![1] + geo.organs[2]![1]) / 2} r={1} data-field="pulse" data-field-tone="life" data-field-at={HOW_TIMES.organs[0]} />

        {[1, 2, 3, 4, 5].map((n, k) => {
          const [x, y] = geo.titles[k]!;
          const title = n <= 3 ? STAGES[k]!.title : n === 4 ? 'Autopsy crew' : 'Verdict';
          const width = (title.length * 0.56 + 1.5) * titleSize;
          const left = portrait ? x : x - width / 2;
          return (
            <g key={n} className="p5-title" style={{ '--at': `${n <= 3 ? HOW_TIMES.stages[k] : n === 4 ? HOW_TIMES.organs[0] : HOW_TIMES.verdict}ms` } as CSSProperties}>
              <circle className="p5-num" cx={left + titleSize * 0.5} cy={y - titleSize * 0.34} r={titleSize * 0.56} />
              <text className="p5-num-text" x={left + titleSize * 0.5} y={y - titleSize * 0.34 + titleSize * 0.22} textAnchor="middle" style={{ fontSize: titleSize * 0.62 }}>
                {n}
              </text>
              <text className="p5-title-text" x={left + titleSize * 1.4} y={y} style={{ fontSize: titleSize }}>
                {title}
              </text>
            </g>
          );
        })}

        <g className="p5-verdict" style={{ '--at': `${HOW_TIMES.verdict}ms` } as CSSProperties}>
          <g className="p5-pill p5-pill-alive">
            <rect x={geo.alive.x} y={geo.alive.y} width={geo.alive.w} height={geo.alive.h} rx={geo.alive.h / 2} />
            <text x={geo.alive.x + geo.alive.w / 2} y={geo.alive.y + geo.alive.h / 2 + 12 * font + 1} textAnchor="middle" style={{ fontSize: 34 * font + 2 }}>
              ALIVE
            </text>
          </g>
          <g className="p5-pill p5-pill-monster">
            <rect x={geo.monster.x} y={geo.monster.y} width={geo.monster.w} height={geo.monster.h} rx={geo.monster.h / 2} />
            <text x={geo.monster.x + geo.monster.w / 2} y={geo.monster.y + geo.monster.h / 2 + 12 * font + 1} textAnchor="middle" style={{ fontSize: 34 * font + 2 }}>
              MONSTER
            </text>
          </g>
          <circle className="p2-anchor" cx={geo.alive.x + geo.alive.w / 2} cy={geo.alive.y + geo.alive.h / 2} r={1} data-field="pulse" data-field-tone="life" data-field-at={HOW_TIMES.verdict} />
          <circle
            className="p2-anchor"
            cx={geo.monster.x + geo.monster.w / 2}
            cy={geo.monster.y + geo.monster.h / 2}
            r={1}
            data-field="tone"
            data-field-tone="red"
            data-field-at={MONSTER_AT}
            data-field-every={HOW_TIMES.loopLength}
          />
          <circle
            className="p2-anchor"
            cx={geo.alive.x + geo.alive.w / 2}
            cy={geo.alive.y + geo.alive.h / 2}
            r={1}
            data-field="tone"
            data-field-tone="green"
            data-field-at={CLEAR_AT}
            data-field-every={HOW_TIMES.loopLength}
          />
        </g>
      </svg>
    </div>
  );
}
