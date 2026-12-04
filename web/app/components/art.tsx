import './art.css';

/**
 * Line drawings for the diagrams (components/diagrams/, shared by the landing
 * page and the pitch deck), in the site's icon style (24-unit grid, round 1.6
 * strokes, currentColor). Each is placed with <Icon> inside a diagram's SVG.
 * No brand marks: Kiro and Claude Code appear as words only.
 */
import type { CSSProperties, ReactNode } from 'react';

export type IconName =
  | 'mail'
  | 'branch'
  | 'install'
  | 'script'
  | 'key'
  | 'token'
  | 'wallet'
  | 'folder'
  | 'lockfile'
  | 'reanimate'
  | 'census'
  | 'changed'
  | 'run'
  | 'shims'
  | 'mcp'
  | 'ci';

const PATHS: Record<IconName, ReactNode> = {
  // An envelope with a code bracket on the letter: the take-home test.
  mail: (
    <>
      <rect x="3" y="5.5" width="18" height="13" rx="2.2" />
      <path d="m3.6 7 8.4 6 8.4-6" />
    </>
  ),
  // A branch splitting off: git clone.
  branch: (
    <>
      <circle cx="6.5" cy="5.5" r="2.2" />
      <circle cx="6.5" cy="18.5" r="2.2" />
      <circle cx="17.5" cy="8" r="2.2" />
      <path d="M6.5 7.7v8.6M17.5 10.2c0 3.6-3.2 4.3-6.4 4.8-2.2.4-3.6 1-4.2 1.9" />
    </>
  ),
  // A parcel with an arrow into it: an install.
  install: (
    <>
      <path d="M4 9.5 12 13l8-3.5M12 13v8M4 9.5V17l8 4 8-4V9.5" />
      <path d="M12 2.5v6.2M9.4 6.2 12 8.8l2.6-2.6" />
    </>
  ),
  // A script page with a prompt on it.
  script: (
    <>
      <path d="M6.5 3h8l4 4v13.2a.8.8 0 0 1-.8.8H6.5a.8.8 0 0 1-.8-.8V3.8a.8.8 0 0 1 .8-.8Z" />
      <path d="m9 11.2 2.4 1.9L9 15M12.8 16.2h3" />
    </>
  ),
  key: (
    <>
      <circle cx="7.5" cy="12" r="4" />
      <path d="M11.5 12H21M17.5 12v3.2M20.5 12v2.4" />
    </>
  ),
  // A token: a coin with a notch.
  token: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M9 9.5h6M12 9.5v6" />
    </>
  ),
  wallet: (
    <>
      <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17v2.5" />
      <rect x="4" y="7.5" width="16.5" height="11.5" rx="2.2" />
      <path d="M20.5 11.2h-3.6a1.5 1.5 0 0 0 0 3h3.6" />
    </>
  ),
  folder: <path d="M3.5 7.2A1.7 1.7 0 0 1 5.2 5.5h4.1l2 2.2h7.5a1.7 1.7 0 0 1 1.7 1.7v8.4a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7Z" />,
  // A ledger page with a padlock: the lockfile.
  lockfile: (
    <>
      <path d="M6 3h8.5L18 6.5v6M18 18.5V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
      <path d="M8 8h5M8 11h4" />
      <rect x="12.5" y="15" width="8" height="6" rx="1.2" />
      <path d="M14.2 15v-1.6a2.3 2.3 0 0 1 4.6 0V15" />
    </>
  ),
  // A parcel struck by lightning: the published body, reanimated.
  reanimate: (
    <>
      <path d="M3.5 10 11 13.5V21l-7.5-3.6Z" />
      <path d="M11 13.5 18.5 10" />
      <path d="M3.5 10 11 6.5l3 1.4" />
      <path d="m17.5 2.5-3 5.2h4l-3 5.3" />
    </>
  ),
  // A folder with a tally of what is inside.
  census: (
    <>
      <path d="M3.5 7.2A1.7 1.7 0 0 1 5.2 5.5h4.1l2 2.2h7.5a1.7 1.7 0 0 1 1.7 1.7v8.4a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7Z" />
      <path d="M8 11.5v4.5M10.5 11.5v4.5M13 11.5v4.5M15.5 11.5v4.5" />
    </>
  ),
  // A folder with a circling arrow: node_modules changed.
  changed: (
    <>
      <path d="M11 19H5.2a1.7 1.7 0 0 1-1.7-1.7V7.2a1.7 1.7 0 0 1 1.7-1.7h4.1l2 2.2h7.5a1.7 1.7 0 0 1 1.7 1.7V11" />
      <path d="M20.5 15.5a3.6 3.6 0 1 1-1.1-2.6M20.6 11.6v1.9h-1.9" />
    </>
  ),
  // A prompt starting something: project code about to run.
  run: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <path d="m10 9.2 4.6 2.8-4.6 2.8Z" />
    </>
  ),
  // A wrapper around a tool: the runtime shims.
  shims: (
    <>
      <path d="M12 3.5 21 8l-9 4.5L3 8Z" />
      <path d="m3 12 9 4.5 9-4.5M3 16l9 4.5 9-4.5" />
    </>
  ),
  // Two ends of a connection: an MCP call.
  mcp: (
    <>
      <path d="M8.5 8.5 6 6M15.5 15.5 18 18" />
      <path d="M9.4 15.6 7.2 13.4a2.6 2.6 0 0 1 0-3.7l2.5-2.5 7.1 7.1-2.5 2.5a2.6 2.6 0 0 1-3.7 0Z" />
      <path d="M3.5 20.5 7 17M13 6l2-2M18 11l2-2" />
    </>
  ),
  // A check on a pipeline: the CI gate.
  ci: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.3 12.2 2.5 2.5 5-5.2" />
    </>
  ),
};

interface IconProps {
  name: IconName;
  /** Centre of the icon in the parent's units. */
  x: number;
  y: number;
  /** Rendered size in the parent's units. */
  size: number;
  className?: string;
  style?: CSSProperties;
}

export function Icon({ name, x, y, size, className, style }: IconProps) {
  const s = size / 24;
  return (
    <g className={className} style={style} transform={`translate(${x - size / 2} ${y - size / 2}) scale(${s})`}>
      <g fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
        {PATHS[name]}
      </g>
    </g>
  );
}

/**
 * A laptop seen from the front, centred on (x, y), screen `w` wide. Its screen shows
 * `lines` code lines; the first `red` of them are drawn as infected.
 */
export function Laptop({
  x,
  y,
  w,
  lines = 8,
  red = 0,
  className,
  prompt = false,
}: {
  x: number;
  y: number;
  w: number;
  lines?: number;
  red?: number;
  className?: string;
  prompt?: boolean;
}) {
  const h = w * 0.64;
  const left = x - w / 2;
  const top = y - h / 2 - w * 0.04;
  const pad = w * 0.045;
  const widths = [0.62, 0.38, 0.74, 0.5, 0.28, 0.66, 0.44, 0.58, 0.34, 0.7];
  const lineH = (h - pad * 2) / (lines + 1.4);
  const baseY = top + h + w * 0.012;
  return (
    <g className={className}>
      <rect className="lt-screen" x={left} y={top} width={w} height={h} rx={w * 0.035} />
      <rect className="lt-glass" x={left + pad * 0.6} y={top + pad * 0.6} width={w - pad * 1.2} height={h - pad * 1.2} rx={w * 0.02} />
      {prompt ? (
        <g className="lt-prompt">
          <path d={`M${x - w * 0.13} ${top + h / 2 - w * 0.075} l${w * 0.085} ${w * 0.075} l${-w * 0.085} ${w * 0.075}`} />
          <path className="lt-caret" d={`M${x - w * 0.01} ${top + h / 2 + w * 0.075} h${w * 0.13}`} />
        </g>
      ) : (
        Array.from({ length: lines }, (_, i) => (
          <rect
            key={i}
            className={i < red ? 'lt-line lt-line-red' : 'lt-line'}
            style={{ '--i': i } as CSSProperties}
            x={left + pad * 1.6 + (i % 3 === 2 ? w * 0.05 : 0)}
            y={top + pad * 1.4 + i * lineH}
            width={(w - pad * 4) * (widths[i % widths.length] ?? 0.5)}
            height={lineH * 0.42}
            rx={lineH * 0.21}
          />
        ))
      )}
      <path className="lt-base" d={`M${left - w * 0.07} ${baseY} H${left + w * 1.07} l${-w * 0.035} ${w * 0.05} H${left - w * 0.035} Z`} />
      <path className="lt-notch" d={`M${x - w * 0.09} ${baseY} h${w * 0.18}`} />
    </g>
  );
}

/** A generic person: head and shoulders in a circle. Nobody in particular. */
export function Avatar({ x, y, r, className }: { x: number; y: number; r: number; className?: string }) {
  return (
    <g className={className}>
      <circle className="av-disc" cx={x} cy={y} r={r} />
      <circle className="av-head" cx={x} cy={y - r * 0.18} r={r * 0.3} />
      <path
        className="av-body"
        d={`M${x - r * 0.6} ${y + r * 0.72} c${r * 0.08} ${-r * 0.44} ${r * 0.3} ${-r * 0.62} ${r * 0.6} ${-r * 0.62} s${r * 0.52} ${r * 0.18} ${r * 0.6} ${r * 0.62}`}
      />
    </g>
  );
}

/** The Autopsy mark's 5×5 grid with a tick picked out (components/icons.tsx), here as a checkpoint. */
export const TICK_CELLS = new Set(['0,2', '1,3', '2,2', '3,1', '4,0']);
export const CROSS_CELLS = new Set(['0,0', '1,1', '2,2', '3,3', '4,4', '4,0', '3,1', '1,3', '0,4']);
