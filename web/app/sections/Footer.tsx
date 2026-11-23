import { BackToTop } from '../components/BackToTop.tsx';
import { HeartMark } from '../components/drawings.tsx';
import { REPO_URL, repoFile, repoTree } from '../site.ts';

export function Footer() {
  return (
    <footer className="footer">
      <div className="seam" aria-hidden="true" />
      <div className="footer-grid">
        <div className="footer-brand">
          <HeartMark className="footer-mark" />
          <p>
            <strong>Dependency Guard</strong>
            <br />
            Is the code in <code>node_modules</code> still the code that was published?
          </p>
        </div>
        <div className="footer-kiro">
          <p className="fig">Built with Kiro</p>
          <p>
            Specs with numbered correctness properties, steering, hooks, custom agents and MCP settings live in{' '}
            <a href={repoTree('.kiro')}>.kiro/</a>; the Kiro power is in <a href={repoTree('kiro-power')}>kiro-power/</a>. Every property
            test names the spec property it checks.
          </p>
        </div>
        <ul className="footer-links">
          <li>
            <a href={REPO_URL}>GitHub</a>
          </li>
          <li>
            <a href={repoFile('README.md')}>README</a>
          </li>
          <li>
            <a href={repoFile('LICENSE')}>MIT license</a>
          </li>
          <li>
            <span className="hashtag">#KiroweenHackathon26</span>
          </li>
        </ul>
      </div>
      <p className="footer-fine">This page makes no third-party requests and sets no cookies. Fonts are served from this site.</p>
      <BackToTop />
    </footer>
  );
}
