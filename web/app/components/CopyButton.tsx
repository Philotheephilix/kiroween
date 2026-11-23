'use client';

/**
 * Copies the text of the nearest [data-copy-source] inside the same
 * [data-copy-scope]. Reading the DOM at click time means what is copied is
 * exactly what is shown (including the origin swapped in by <SiteOrigin>).
 */
import { useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Insecure context or denied permission: fall back to a hidden textarea.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

export function CopyButton({ label }: { label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async (event: MouseEvent<HTMLButtonElement>) => {
    const source = event.currentTarget.closest('[data-copy-scope]')?.querySelector('[data-copy-source]');
    const text = source?.textContent?.replace(/\n$/, '') ?? '';
    const ok = text !== '' && (await writeClipboard(text));
    setState(ok ? 'copied' : 'failed');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 1800);
  };

  return (
    <button type="button" className="copy" data-state={state} onClick={copy} aria-label={`Copy ${label}`}>
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        {state === 'copied' ? (
          <path d="M3 8.6c1.3.9 2.4 2.1 3.2 3.5C7.8 8.6 10 5.8 13 3.6" />
        ) : (
          <>
            <path d="M5.5 5.2V3.4c0-.6.4-1 1-1h6.2c.6 0 1 .4 1 1v6.3c0 .6-.4 1-1 1h-1.9" />
            <rect x="2.3" y="5.3" width="8.2" height="8.3" rx="1" />
          </>
        )}
      </svg>
      <span className="copy-text" aria-live="polite">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select & copy' : 'Copy'}
      </span>
    </button>
  );
}
