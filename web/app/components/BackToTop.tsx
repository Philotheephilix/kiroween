'use client';

/**
 * A small "back to top" link for narrow screens, where the top bar does not
 * stay in view. It appears once the reader is two screens down. Without
 * scripts it stays hidden (the page is still one scroll away from the nav).
 */
import { useEffect, useState } from 'react';

export function BackToTop() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const update = () => setShown(window.scrollY > window.innerHeight * 2);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);
  return (
    <a className="back-to-top" href="#top" data-shown={shown} aria-hidden={!shown} tabIndex={shown ? undefined : -1}>
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M8 13V3.5M4 7.2 8 3.2l4 4" />
      </svg>
      <span>Top</span>
    </a>
  );
}
