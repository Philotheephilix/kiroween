'use client';

/**
 * The hero's primary action: brings the replay terminal into view and plays it
 * from the tamper. Without scripts it is a plain link to the terminal, which
 * then shows the whole recorded run.
 */
import type { MouseEvent, ReactNode } from 'react';
import { REPLAY_EVENT } from './Terminal.tsx';

export function ReplayButton({ target, className, children }: { target: string; className?: string; children: ReactNode }) {
  const play = (event: MouseEvent<HTMLAnchorElement>) => {
    const figure = document.getElementById(target);
    if (!figure) return;
    event.preventDefault();
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const rect = figure.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > window.innerHeight) figure.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    window.dispatchEvent(new Event(REPLAY_EVENT));
    figure.querySelector<HTMLElement>('.term-screen')?.focus({ preventScroll: true });
  };
  return (
    <a className={className} href={`#${target}`} onClick={play}>
      {children}
    </a>
  );
}
