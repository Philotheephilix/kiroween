/**
 * Slide 3: how they get in. A chain that lights link by link, from a
 * take-home test to secrets leaving the laptop; then (one build step) the
 * same chain starting from people you trust, whose checks turn red.
 */
import type { CSSProperties } from 'react';
import { Avatar, Icon } from '../art.tsx';
import type { IconName } from '../art.tsx';

interface Link {
  icon: IconName;
  label: string;
  mono?: boolean;
  note?: string;
  bad?: boolean;
}

const CHAIN: Link[] = [
  { icon: 'mail', label: 'Take-home test' },
  { icon: 'branch', label: 'git clone', mono: true },
  { icon: 'install', label: 'npm install', mono: true, note: 'feels harmless' },
  { icon: 'script', label: 'hidden script runs', bad: true },
  { icon: 'key', label: 'secrets leave', bad: true },
];

const TRUSTED: { label: string; into: number }[] = [
  { label: 'teammate’s PR', into: 1 },
  { label: 'maintainer’s update', into: 2 },
  { label: 'official package', into: 2 },
];

/** Milliseconds between links lighting up. */
const BEAT = 750;

interface Geometry {
  view: string;
  nodes: [number, number][];
  r: number;
  font: number;
  /** Label position relative to a node. */
  label: (x: number, y: number) => { x: number; y: number; anchor: 'middle' | 'start' };
  caption: { x: number; y: number; lines: string[] };
  people: [number, number][];
  pr: number;
  feeds: boolean;
}

const LANDSCAPE: Geometry = {
  view: '0 0 1920 1080',
  nodes: [
    [250, 470],
    [610, 470],
    [970, 470],
    [1330, 470],
    [1690, 470],
  ],
  r: 64,
  font: 1,
  label: (x, y) => ({ x, y: y - 112, anchor: 'middle' }),
  caption: { x: 108, y: 820, lines: ['Or from someone', 'you trust.'] },
  people: [
    [760, 812],
    [1080, 812],
    [1400, 812],
  ],
  pr: 58,
  feeds: true,
};

const PORTRAIT: Geometry = {
  view: '0 0 600 1000',
  nodes: [
    [92, 60],
    [92, 186],
    [92, 312],
    [92, 438],
    [92, 564],
  ],
  r: 46,
  font: 0.86,
  label: (x, y) => ({ x: x + 76, y: y + 10, anchor: 'start' }),
  caption: { x: 300, y: 684, lines: ['Or from someone you trust.'] },
  people: [
    [120, 768],
    [300, 768],
    [480, 768],
  ],
  pr: 42,
  feeds: false,
};

/** When the trusted faces follow the chain on their own (landing page): after its last link has lit. */
const AUTO_TRUST = 400 + CHAIN.length * BEAT + 600;

export function LureChain({
  step,
  portrait,
  autoTrust = false,
  className = 'pitch-art',
  view,
}: {
  step: number;
  portrait: boolean;
  /** Landing page: the trusted faces follow the chain by themselves instead of on a build step. */
  autoTrust?: boolean;
  className?: string;
  view?: string;
}) {
  const geo = portrait ? PORTRAIT : LANDSCAPE;
  const { r, font } = geo;
  const trusted = autoTrust || step > 0;
  const trustAt = autoTrust ? AUTO_TRUST : 0;
  return (
    <svg
      className={`art ${className}`}
      viewBox={view ?? geo.view}
      role="img"
      aria-label={`A take-home test leads to git clone, then npm install, then a hidden script runs and secrets leave the laptop.${trusted ? ' The same chain can start from someone you trust: a teammate’s pull request, a maintainer’s update, an official package.' : ''}`}
    >
      {geo.nodes.slice(1).map(([x, y], i) => {
        const [px, py] = geo.nodes[i]!;
        const d = portrait ? `M${px} ${py + r + 12} V${y - r - 12}` : `M${px + r + 14} ${py} H${x - r - 14}`;
        return <path key={i} className="lure-wire" data-bad={i >= 2} d={d} pathLength={1} style={{ '--i': i } as CSSProperties} />;
      })}
      {CHAIN.map((link, i) => {
        const [x, y] = geo.nodes[i]!;
        const at = geo.label(x, y);
        return (
          <g key={link.label} className="lure-link" data-bad={link.bad ?? false} style={{ '--i': i } as CSSProperties}>
            <circle className="lure-ring" cx={x} cy={y} r={r} />
            <circle className="lure-halo" cx={x} cy={y} r={r} />
            {i === 4 ? (
              <g className="lure-loot">
                {(['key', 'token', 'wallet'] as const).map((name, k) => (
                  <g key={name} className="lure-loot-item" style={{ '--k': k } as CSSProperties}>
                    <Icon name={name} x={x + (k - 1) * r * 0.62} y={y + (k === 1 ? -r * 0.2 : r * 0.12)} size={r * 0.62} />
                  </g>
                ))}
              </g>
            ) : (
              <Icon name={link.icon} x={x} y={y} size={r * 0.95} className="lure-icon" />
            )}
            <text
              className={link.mono ? 'lure-label lure-mono' : 'lure-label'}
              x={at.x}
              y={at.y}
              textAnchor={at.anchor}
              style={{ fontSize: 32 * font }}
            >
              {link.label}
            </text>
            {link.note ? (
              <text className="lure-note" x={at.x} y={at.y + 38 * font} textAnchor={at.anchor} style={{ fontSize: 24 * font }}>
                {link.note}
              </text>
            ) : null}
            <circle
              className="field-anchor"
              cx={x}
              cy={y}
              r={1}
              data-field="pulse"
              data-field-tone={link.bad ? 'rot' : 'life'}
              data-field-at={400 + i * BEAT}
            />
          </g>
        );
      })}

      <g className="lure-trust" data-on={trusted} aria-hidden={!trusted} style={{ '--trust-delay': `${trustAt}ms` } as CSSProperties}>
        <text
          className="lure-caption"
          x={geo.caption.x}
          y={geo.caption.y}
          textAnchor={portrait ? 'middle' : 'start'}
          style={{ fontSize: portrait ? 30 : 46 }}
        >
          {geo.caption.lines.map((line, k) => (
            <tspan key={line} x={geo.caption.x} dy={k === 0 ? 0 : 56}>
              {line}
            </tspan>
          ))}
        </text>
        {TRUSTED.map((who, k) => {
          const [x, y] = geo.people[k]!;
          const [nx, ny] = geo.nodes[who.into]!;
          const pr = geo.pr;
          const feed = `M${x} ${y - pr - 12} C${x} ${y - pr - 120} ${nx + (x - nx) * 0.15} ${ny + r + 130} ${nx + (x - nx) * 0.08} ${ny + r + 14}`;
          return (
            <g key={who.label} className="lure-person" style={{ '--k': k } as CSSProperties}>
              {geo.feeds ? <path className="lure-feed" d={feed} pathLength={1} /> : null}
              <Avatar x={x} y={y} r={pr} className="lure-avatar" />
              <g className="lure-badge lure-badge-ok">
                <circle cx={x + pr * 0.72} cy={y + pr * 0.68} r={pr * 0.36} />
                <path d={`M${x + pr * 0.56} ${y + pr * 0.7} l${pr * 0.12} ${pr * 0.12} l${pr * 0.22} ${-pr * 0.24}`} />
              </g>
              <g className="lure-badge lure-badge-bad">
                <circle cx={x + pr * 0.72} cy={y + pr * 0.68} r={pr * 0.36} />
                <path
                  d={`M${x + pr * 0.6} ${y + pr * 0.56} l${pr * 0.24} ${pr * 0.24} M${x + pr * 0.84} ${y + pr * 0.56} l${-pr * 0.24} ${pr * 0.24}`}
                />
              </g>
              <text className="lure-who" x={x} y={y + pr + (portrait ? 30 : 50)} textAnchor="middle" style={{ fontSize: portrait ? 21 : 30 }}>
                {portrait
                  ? // Two short lines on a narrow screen.
                    [who.label.slice(0, who.label.lastIndexOf(' ')), who.label.slice(who.label.lastIndexOf(' ') + 1)].map((line, n) => (
                      <tspan key={line} x={x} dy={n === 0 ? 0 : 24}>
                        {line}
                      </tspan>
                    ))
                  : who.label}
              </text>
              <circle
                className="field-anchor"
                cx={x}
                cy={y}
                r={1}
                data-field="pulse"
                data-field-tone="rot"
                data-field-step={autoTrust ? 0 : 1}
                data-field-at={trustAt + 1300 + k * 260}
              />
            </g>
          );
        })}
      </g>
    </svg>
  );
}
