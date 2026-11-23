/**
 * Line drawings in the manner of an anatomical plate: the stitched-heart mark
 * and one specimen per organ. Stroke-only, currentColor, decorative
 * (aria-hidden): the text next to each drawing carries the meaning.
 */
import type { ReactNode } from 'react';

interface DrawingProps {
  className?: string;
}

function Svg({ viewBox, className, children }: { viewBox: string; className?: string; children: ReactNode }) {
  return (
    <svg
      viewBox={viewBox}
      className={className}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** A heart sewn shut along a seam: the site's mark and favicon. */
export function HeartMark({ className }: DrawingProps) {
  return (
    <Svg viewBox="0 0 32 32" className={className}>
      <path
        strokeWidth="2.1"
        d="M16 27.4c-1.3-1.1-10.3-7.2-11.1-13.4C4.3 9.5 7.2 6.3 10.6 6.4c2.5.1 4.2 1.6 5.4 3.6 1.3-2.1 3.1-3.7 5.7-3.6 3.4.1 6.2 3.3 5.6 7.7-.8 6-9.9 12.2-11.3 13.3Z"
      />
      <path className="mark-seam" strokeWidth="1.6" d="M16.1 10.4 14.7 15l2.9 3.3-1.9 5.3" />
      <path className="mark-seam" strokeWidth="1.3" d="M13.6 11.9l4.6 1M13.4 16.6l4.4-.9M14.6 20.6l3.7 1.3" />
    </Svg>
  );
}

/** byte-diff: the true body and the installed body side by side, one byte under the lens. */
function ByteDiff() {
  const rows = [10, 19, 28, 37, 46];
  return (
    <>
      {rows.map((y) => (
        <rect key={`a${y}`} x="6" y={y} width="13" height="5.5" rx="1.2" />
      ))}
      {rows.map((y) => (
        <rect key={`b${y}`} x="24" y={y} width="13" height="5.5" rx="1.2" className={y === 28 ? 'ink-red' : undefined} />
      ))}
      <path className="hair" d="M19.8 13h3.4M19.8 22h3.4M19.8 40h3.4M19.8 49h3.4" />
      <circle cx="38" cy="31" r="11.5" />
      <path strokeWidth="3.2" d="M46.4 39.6 56 49.4" />
      <path className="hair" d="M31 25.5c1.6-1.7 3.6-2.6 5.8-2.6" />
    </>
  );
}

/** script-sniffer: an unrolled script with one line stitched into it. */
function ScriptSniffer() {
  return (
    <>
      <path d="M15 11h30c2.4 0 4 1.6 4 3.6S47.4 18 45 18" />
      <path d="M15 11c-2.4 0-4 1.6-4 3.6s1.6 3.4 4 3.4h2v32" />
      <path d="M45 18v31c0 2.4-1.6 4-4 4H13c2.4 0 4-1.6 4-4" />
      <path className="hair" d="M22 24h17M22 30h13M22 36h16" />
      <path className="ink-red" strokeDasharray="2.4 2.6" d="M22 43h18" />
      <path className="ink-red" strokeWidth="1.2" d="M24.2 40.6l2 4.8M30 40.6l2 4.8M35.8 40.6l2 4.8" />
    </>
  );
}

/** Points of a scalloped wax seal, computed once. */
const SEAL = (() => {
  const points: string[] = [];
  const teeth = 18;
  for (let i = 0; i < teeth * 2; i++) {
    const angle = (Math.PI * i) / teeth - Math.PI / 2;
    const radius = i % 2 === 0 ? 17 : 14.6;
    points.push(`${(32 + radius * Math.cos(angle)).toFixed(2)},${(27 + radius * Math.sin(angle)).toFixed(2)}`);
  }
  return points.join(' ');
})();

/** provenance: the registry's seal, ribbon and all. */
function Provenance() {
  return (
    <>
      <path d="M23 39.5 18.5 57l5.6-3.2 3.4 5.2 3.4-14.3" />
      <path d="M41 39.5 45.5 57l-5.6-3.2-3.4 5.2-3.4-14.3" />
      <polygon points={SEAL} />
      <circle cx="32" cy="27" r="10" className="hair" />
      <path className="ink-green" strokeWidth="2" d="M27 27.4c1.3.8 2.4 2 3.2 3.4 1.5-3.3 3.6-5.9 6.4-8" />
    </>
  );
}

/** graph-drift: the ledger's tree, with one limb not where the ledger put it. */
function GraphDrift() {
  return (
    <>
      <path className="hair" d="M32 13 18 29M32 13l14 16M18 29l-8 18M18 29l7 18M46 29l-6 18" />
      <path className="hair" strokeDasharray="2 3" d="M46 29l8 18" />
      <circle cx="32" cy="11" r="4" />
      <circle cx="18" cy="29" r="3.6" />
      <circle cx="46" cy="29" r="3.6" />
      <circle cx="10" cy="49" r="3.2" />
      <circle cx="25" cy="49" r="3.2" />
      <circle cx="40" cy="49" r="3.2" />
      <circle cx="54" cy="49" r="3.2" strokeDasharray="2 2.4" className="hair" />
      <circle cx="57" cy="36" r="3.2" className="ink-red" />
      <path className="ink-red" strokeWidth="1.2" d="M54.4 45.2c.4-2.6 1-4.6 1.9-5.9M54.6 39.6l1.8-.4.3 1.8" />
    </>
  );
}

const ORGANS = {
  'byte-diff': ByteDiff,
  'script-sniffer': ScriptSniffer,
  provenance: Provenance,
  'graph-drift': GraphDrift,
} as const;

export type OrganName = keyof typeof ORGANS;

export function OrganDrawing({ organ, className }: { organ: OrganName } & DrawingProps) {
  const Drawing = ORGANS[organ];
  return (
    <Svg viewBox="0 0 64 64" className={className}>
      <Drawing />
    </Svg>
  );
}
