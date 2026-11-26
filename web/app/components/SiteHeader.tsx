'use client';

/**
 * The fixed top bar: the mark, a glass pill of section links that marks the
 * section in view, and the GitHub pill. Past the hero the bar gains a frosted
 * band so it stays legible over content.
 */
import { useEffect, useState } from 'react';
import { REPO_URL } from '../site.ts';
import { GitHubIcon, Mark } from './icons.tsx';

export interface NavItem {
  id: string;
  label: string;
}

export function SiteHeader({ items }: { items: NavItem[] }) {
  const [current, setCurrent] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });

    const sections = items.map((item) => document.getElementById(item.id)).filter((el): el is HTMLElement => el !== null);
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setCurrent(entry.target.id);
          else setCurrent((id) => (id === entry.target.id ? null : id));
        }
      },
      // A thin line across the upper middle of the viewport: the section crossing it is "current".
      { rootMargin: '-40% 0px -55% 0px' },
    );
    for (const section of sections) observer.observe(section);
    return () => {
      window.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [items]);

  return (
    <header className="site-header" data-scrolled={scrolled}>
      <a className="brand" href="#top" aria-label="Dependency Guard, back to top">
        <Mark className="brand-mark" />
        <span className="brand-name">Dependency Guard</span>
      </a>
      <nav className="pill-nav" aria-label="Sections">
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <a href={`#${item.id}`} aria-current={current === item.id ? 'location' : undefined}>
                {item.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <a className="pill pill-outline header-repo" href={REPO_URL} aria-label="Dependency Guard on GitHub">
        <GitHubIcon />
        <span className="header-repo-text">GitHub</span>
      </a>
    </header>
  );
}
