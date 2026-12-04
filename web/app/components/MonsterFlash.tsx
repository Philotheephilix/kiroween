'use client';

/**
 * Wraps the replay terminal: when it reaches MONSTER while its section is in
 * front, the page's dot field floods red, and green returns a moment later.
 */
import { useRef } from 'react';
import type { ReactNode } from 'react';
import { useVerdictFlash } from './Field.tsx';

export function MonsterFlash({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useVerdictFlash(ref, () => ref.current?.closest('[data-scene]')?.getAttribute('data-front') === 'true');
  return <div ref={ref}>{children}</div>;
}
