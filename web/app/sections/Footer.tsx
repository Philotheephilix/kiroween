import { REPO_URL, repoFile } from '../site.ts';

export function Footer() {
  return (
    <footer className="footer">
      <p>Dependency Guard</p>
      <p>Kiroween 2026 · Frankenstein category</p>
      <ul>
        <li>
          <a href={repoFile('LICENSE')}>MIT</a>
        </li>
        <li>
          <a href={REPO_URL}>GitHub</a>
        </li>
      </ul>
    </footer>
  );
}
