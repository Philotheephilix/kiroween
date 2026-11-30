'use client';

/**
 * WAI-ARIA tabs as a pill switcher: arrow keys move between tabs, Home/End
 * jump, the panel follows focus. Each panel's id is also an in-page anchor:
 * a link to #install-action opens that tab and scrolls to it. Panels are
 * server-rendered; without scripts every panel shows (globals.css).
 */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

export interface TabItem {
  /** The panel's id, and the anchor that opens it. */
  id: string;
  title: ReactNode;
  content: ReactNode;
}

export function Tabs({ label, items }: { label: string; items: TabItem[] }) {
  const [active, setActive] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const root = useRef<HTMLDivElement>(null);

  // Open the tab a link points at (#install-mcp), on load and on every hash change.
  useEffect(() => {
    const open = (scroll: boolean) => {
      const index = items.findIndex((item) => `#${item.id}` === window.location.hash);
      if (index < 0) return;
      setActive(index);
      if (scroll) {
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        requestAnimationFrame(() => root.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }));
      }
    };
    open(true);
    const onHash = () => open(true);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [items]);

  // The URL follows the open tab, so a link to another tab always changes the hash (and opens it).
  const show = (index: number) => {
    setActive(index);
    const id = items[index]?.id;
    if (id !== undefined && window.location.hash !== `#${id}`) window.history.replaceState(null, '', `#${id}`);
  };

  const select = (index: number) => {
    const next = (index + items.length) % items.length;
    show(next);
    buttons.current[next]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const moves: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: items.length - 1 };
    const target = moves[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(target);
  };

  return (
    <div className="tabs" ref={root}>
      <div className="tab-list" role="tablist" aria-label={label}>
        {items.map((item, i) => (
          <button
            key={item.id}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${item.id}`}
            aria-controls={item.id}
            aria-selected={i === active}
            tabIndex={i === active ? 0 : -1}
            className="tab"
            onClick={() => show(i)}
            onKeyDown={(event) => onKeyDown(event, i)}
          >
            {item.title}
          </button>
        ))}
      </div>
      {items.map((item, i) => (
        <div key={item.id} role="tabpanel" id={item.id} aria-labelledby={`tab-${item.id}`} hidden={i !== active} className="tab-panel">
          <h3 className="tab-heading">{item.title}</h3>
          {item.content}
        </div>
      ))}
    </div>
  );
}
