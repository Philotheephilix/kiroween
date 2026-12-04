/** Small line icons, drawn for this site. All are decorative (aria-hidden). */
import type { ReactNode } from 'react';
import type { ConsultKind, Organ } from '../content.ts';

/** The mark: a 5×5 patch of the hero's dot matrix with a tick picked out in its brightest green. */
const TICK = new Set(['0,2', '1,3', '2,2', '3,1', '4,0']);

export function Mark({ className }: { className?: string }) {
  const dots: ReactNode[] = [];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) {
      const on = TICK.has(`${col},${row}`);
      dots.push(<rect key={`${col}-${row}`} x={5.2 + col * 5} y={5.2 + row * 5} width="2.6" height="2.6" rx="0.5" fill={on ? '#b0e6bc' : '#447654'} />);
    }
  }
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" fill="#1a3326" />
      {dots}
    </svg>
  );
}

export function GitHubIcon() {
  return (
    <svg className="icon icon-fill" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 .2a8 8 0 0 0-2.5 15.6c.4 0 .5-.2.5-.4v-1.5c-2.2.5-2.7-1-2.7-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.3 1.9.9 2.4.7 0-.5.3-.9.5-1.1-1.8-.2-3.6-.9-3.6-4 0-.9.3-1.6.8-2.1-.1-.2-.4-1 .1-2.1 0 0 .7-.2 2.2.8a7.5 7.5 0 0 1 4 0c1.5-1 2.2-.8 2.2-.8.4 1.1.2 1.9.1 2.1.5.6.8 1.3.8 2.1 0 3.1-1.9 3.8-3.6 4 .3.3.6.8.6 1.5v2.2c0 .2.1.5.6.4A8 8 0 0 0 8 .2Z" />
    </svg>
  );
}

export function PlayIcon() {
  return (
    <svg className="icon icon-fill" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M5 3.3v9.4c0 .4.4.6.7.4l7-4.7c.3-.2.3-.6 0-.8l-7-4.7c-.3-.2-.7 0-.7.4Z" />
    </svg>
  );
}

export const ORGAN_PATHS: Record<Organ, ReactNode> = {
  // Lines of a file, one of them added.
  'byte-diff': <path d="M4 6h11M4 10h7M4 14h11M4 18h5M17.5 15v6M14.5 18h6" />,
  // A prompt inside a script.
  'script-sniffer': (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="3" />
      <path d="M7.5 10l3 2.2-3 2.2M12.5 15h4" />
    </>
  ),
  // A seal with a tick and two ribbons.
  provenance: (
    <>
      <circle cx="12" cy="9.5" r="6" />
      <path d="M9.4 9.6l1.8 1.8 3.4-3.6M8.6 14.4 7.5 21l4.5-2.3 4.5 2.3-1.1-6.6" />
    </>
  ),
  // A graph whose third node has drifted from where it belongs.
  'graph-drift': (
    <>
      <circle cx="6" cy="6" r="2.4" />
      <circle cx="18" cy="6" r="2.4" />
      <circle cx="15.5" cy="18" r="2.4" />
      <path d="M8.4 6h7.2M7.2 8.1l2.6 4.6M17.4 8.3l-1.3 7.3" />
      <circle cx="9.5" cy="15.5" r="2.4" strokeDasharray="1.6 1.9" />
    </>
  ),
};

export function OrganIcon({ organ }: { organ: Organ }) {
  return (
    <svg className="organ-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {ORGAN_PATHS[organ]}
    </svg>
  );
}

const CONSULT_PATHS: Record<ConsultKind, ReactNode> = {
  // A wax seal pressed on a lid.
  seal: (
    <>
      <path d="M4 7.5h16M6 7.5v11.5a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V7.5M9 4h6" />
      <circle cx="12" cy="13.5" r="3.2" />
      <path d="M12 12v3" />
    </>
  ),
  // A warning flag on a pole.
  advisories: <path d="M6 21V4M6 4.5h10.5l-2.2 3.7 2.2 3.8H6M10.6 6.6v1.9M10.6 10.2v.1" />,
  // A report sheet with a pin on one line.
  sarif: (
    <>
      <path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10.5A.5.5 0 0 1 6.5 20V4a.5.5 0 0 1 .5-.5ZM14 3.5V7.5h4" />
      <path d="M9 11h6M9 14.5h2.5M9 18h5" />
      <circle cx="15" cy="14.5" r="1.2" />
    </>
  ),
};

export function ConsultIcon({ kind }: { kind: ConsultKind }) {
  return (
    <svg className="organ-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {CONSULT_PATHS[kind]}
    </svg>
  );
}
