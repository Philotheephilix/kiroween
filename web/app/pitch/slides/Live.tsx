'use client';

/**
 * Slide 7: published and live. The install command is the hero; beside it the
 * landing page's replay terminal plays the real recorded run (clean ALIVE,
 * tamper, MONSTER), and the field flushes red when the MONSTER lands.
 *
 * Whether the package is on npm comes from release.json (onRegistry, checked
 * when the site is built): until it is, the slide says so and gives the
 * tarball command that works today. Rebuilding after `npm publish` flips it.
 */
import { useEffect, useRef } from 'react';
import { CopyButton } from '../../components/CopyButton.tsx';
import { GitHubIcon, Mark } from '../../components/icons.tsx';
import { Terminal } from '../../components/Terminal.tsx';
import type { DemoLine } from '../../replay.ts';
import { fieldEvent } from '../Field.tsx';

export interface LiveRelease {
  version: string;
  /** "167.9 kB" */
  size: string;
  onRegistry: boolean | null;
  /** Absolute URL of the tarball on the site. */
  tarballUrl: string;
}

export interface LiveLinks {
  npm: string;
  repo: string;
  site: string;
}

const RED_HOLD = 2600;

const bare = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

export function Live({ release, demo, links, active }: { release: LiveRelease | null; demo: DemoLine[]; links: LiveLinks; active: boolean }) {
  const term = useRef<HTMLDivElement>(null);
  const live = release?.onRegistry === true;

  // The MONSTER verdict turns the field red for a moment, then the green returns.
  useEffect(() => {
    const host = term.current;
    if (!active || !host) return;
    let timer = 0;
    let was = host.querySelector('.lamps-verdict')?.getAttribute('data-verdict') ?? null;
    const observer = new MutationObserver(() => {
      const now = host.querySelector('.lamps-verdict')?.getAttribute('data-verdict') ?? null;
      if (now === was) return;
      was = now;
      if (now !== 'MONSTER') return;
      fieldEvent(host, { kind: 'tone', tone: 'red' });
      window.clearTimeout(timer);
      timer = window.setTimeout(() => fieldEvent(host, { kind: 'tone', tone: 'green' }), RED_HOLD);
    });
    observer.observe(host, { subtree: true, attributes: true, attributeFilter: ['data-verdict'] });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [active]);

  return (
    <div className="pitch-frame p7" data-live={live}>
      <div className="p7-copy">
        <h2 className="pitch-h p7-h" data-field="focus">
          <span className="p7-dot" aria-hidden="true" />
          {live ? 'Live on npm.' : 'Publishing soon.'}
          {release ? <span className="p7-version">v{release.version}</span> : null}
        </h2>

        <div className="p7-cmd" data-copy-scope="">
          <code data-copy-source="">npm i -g autopsy-cli</code>
          {live ? <CopyButton label="the install command" /> : null}
        </div>

        {!live && release ? (
          <div className="p7-today" data-copy-scope="">
            <p>
              Install it today from the site
              <CopyButton label="the tarball install command" />
            </p>
            <code data-copy-source="">
              npm i -g <span className="p7-url">{release.tarballUrl}</span>
            </code>
          </div>
        ) : null}

        {release ? (
          <dl className="p7-facts">
            <div>
              <dt>version</dt>
              <dd>{release.version}</dd>
            </div>
            <div>
              <dt>tarball</dt>
              <dd>{release.size}</dd>
            </div>
          </dl>
        ) : null}

        <ul className="p7-links">
          {live ? (
            <li>
              <a href={links.npm}>
                <span className="p7-link-tag" aria-hidden="true">
                  npm
                </span>
                {bare(links.npm)}
              </a>
            </li>
          ) : null}
          <li>
            <a href={links.repo}>
              <GitHubIcon />
              {bare(links.repo)}
            </a>
          </li>
          <li>
            <a href={links.site}>
              <Mark className="p7-mark" />
              {bare(links.site)}
            </a>
          </li>
        </ul>
      </div>

      <div className="p7-term" ref={term}>
        <Terminal lines={demo} title="~/autopsy-demo" label="Recorded terminal session: a clean scan, a tamper, and a second scan" />
      </div>
    </div>
  );
}
