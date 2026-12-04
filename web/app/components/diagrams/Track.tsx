/**
 * Slide 6: when it checks. An agent's working session as a track; Autopsy's
 * checkpoints light one after another, then a guard light keeps running the
 * track and each checkpoint answers as it passes.
 */
import type { CSSProperties } from 'react';
import { Icon } from '../art.tsx';
import type { IconName } from '../art.tsx';

interface Checkpoint {
  icon: IconName;
  /** What the agent (or CI) runs, set in mono. */
  code: [string, string?];
  /** When Autopsy checks, in 2–4 words. */
  when: string;
}

const CHECKPOINTS: Checkpoint[] = [
  { icon: 'install', code: ['npm install', '--ignore-scripts'], when: 'before installs' },
  { icon: 'changed', code: ['node_modules/'], when: 'after it changes' },
  { icon: 'run', code: ['npm test', 'npx, node'], when: 'before code runs' },
  { icon: 'shims', code: ['make test', 'git hooks'], when: 'inside scripts' },
  { icon: 'mcp', code: ['MCP'], when: 'when asked' },
  { icon: 'ci', code: ['git push'], when: 'in CI' },
];

/** The intro lights checkpoint i at LIGHT + i * STEP ms; the guard light then laps the track every LAP ms. */
const LIGHT = 500;
const STEP = 520;
const LAP = 7000;
const LAP_START = LIGHT + STEP * CHECKPOINTS.length + 500;
/** The share of a lap the guard light spends travelling (the rest it rests at the end). */
const TRAVEL = 0.45;

interface Geometry {
  view: string;
  stations: [number, number][];
  r: number;
  track: string;
  code: (x: number, y: number) => { x: number; y: number; anchor: 'middle' | 'start' };
  when: (x: number, y: number) => { x: number; y: number; anchor: 'middle' | 'start' };
  font: number;
  groups: { from: number; to: number; label: string }[];
}

const LANDSCAPE: Geometry = {
  view: '0 0 1920 1080',
  stations: [230, 522, 814, 1106, 1398, 1690].map((x) => [x, 668] as [number, number]),
  r: 60,
  track: 'M96 668 H1824',
  code: (x, y) => ({ x, y: y - 150, anchor: 'middle' }),
  when: (x, y) => ({ x, y: y + 124, anchor: 'middle' }),
  font: 1,
  groups: [
    { from: 0, to: 4, label: 'In Kiro and Claude Code' },
    { from: 5, to: 5, label: 'GitHub Action' },
  ],
};

const PORTRAIT: Geometry = {
  view: '0 0 600 1000',
  stations: [70, 200, 330, 460, 590, 720].map((y) => [82, y] as [number, number]),
  r: 40,
  track: 'M82 16 V774',
  code: (x, y) => ({ x: x + 70, y: y - 6, anchor: 'start' }),
  when: (x, y) => ({ x: x + 70, y: y + 30, anchor: 'start' }),
  font: 0.8,
  groups: [],
};

export function Track({ portrait, className = 'pitch-art', view }: { portrait: boolean; className?: string; view?: string }) {
  const geo = portrait ? PORTRAIT : LANDSCAPE;
  const { r, font } = geo;
  const first = geo.stations[0]!;
  const last = geo.stations[geo.stations.length - 1]!;
  const span = portrait ? last[1] - first[1] : last[0] - first[0];
  return (
    <svg
      className={`art ${className}`}
      viewBox={view ?? geo.view}
      role="img"
      aria-label="Autopsy checks before installs, which run with --ignore-scripts; after node_modules changes; before project code runs; inside make, scripts and git hooks through shims; when the agent asks over MCP in Kiro or Claude Code; and in CI as a GitHub Action"
    >
      <path className="track-track" d={geo.track} pathLength={1} />
      <path
        className="track-guard"
        d={portrait ? `M${first[0]} ${first[1]} V${last[1]}` : `M${first[0]} ${first[1]} H${last[0]}`}
        pathLength={100}
        style={{ '--lap': `${LAP}ms`, '--start': `${LAP_START}ms` } as CSSProperties}
      />

      {geo.groups.map((group) => {
        const a = geo.stations[group.from]!;
        const b = geo.stations[group.to]!;
        const y = 376;
        const x0 = a[0] - 124;
        const x1 = b[0] + 124;
        return (
          <g key={group.label} className="track-group">
            <path d={`M${x0} ${y + 26} V${y + 10} H${x1} V${y + 26}`} />
            <text x={(x0 + x1) / 2} y={y - 12} textAnchor="middle" style={{ fontSize: 28 }}>
              {group.label}
            </text>
          </g>
        );
      })}

      {CHECKPOINTS.map((point, i) => {
        const [x, y] = geo.stations[i]!;
        const code = geo.code(x, y);
        const when = geo.when(x, y);
        const along = (portrait ? y - first[1] : x - first[0]) / span;
        const style = {
          '--at': `${LIGHT + i * STEP}ms`,
          // The guard light reaches this checkpoint at this point of each lap.
          '--pass': `${LAP_START + along * TRAVEL * LAP}ms`,
          '--lap': `${LAP}ms`,
        } as CSSProperties;
        return (
          <g key={point.when} className="track-point" style={style}>
            <circle className="track-halo" cx={x} cy={y} r={r} />
            <circle className="track-ring" cx={x} cy={y} r={r} />
            <Icon name={point.icon} x={x} y={y} size={r * 0.95} className="track-icon" />
            <text
              className="track-code"
              x={code.x}
              y={portrait ? code.y : code.y - (point.code[1] ? 40 : 0)}
              textAnchor={code.anchor}
              style={{ fontSize: 27 * font }}
            >
              <tspan>{point.code[0]}</tspan>
              {point.code[1] ? (
                <tspan className={i === 0 ? 'track-flag' : undefined} x={portrait ? undefined : code.x} dy={portrait ? undefined : 40}>
                  {portrait ? ` ${point.code[1]}` : point.code[1]}
                </tspan>
              ) : null}
            </text>
            <text className="track-when" x={when.x} y={when.y} textAnchor={when.anchor} style={{ fontSize: 33 * font }}>
              {point.when}
            </text>
            <circle className="field-anchor" cx={x} cy={y} r={1} data-field="pulse" data-field-tone="life" data-field-at={LIGHT + i * STEP} />
            <circle
              className="field-anchor"
              cx={x}
              cy={y}
              r={1}
              data-field="pulse"
              data-field-tone="life"
              data-field-at={Math.round(LAP_START + along * TRAVEL * LAP)}
              data-field-every={LAP}
            />
          </g>
        );
      })}
    </svg>
  );
}
