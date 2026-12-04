import { REPO_URL, repoFile, sitePath } from '../site.ts';

export function Footer() {
  return (
    <footer className="footer">
      <p>Autopsy</p>
      <p>Kiroween 2026 · Frankenstein category</p>
      <ul>
        <li>
          <a href={repoFile('LICENSE')}>MIT</a>
        </li>
        <li>
          <a href={REPO_URL}>GitHub</a>
        </li>
        <li>
          <a href={sitePath('/pitch/')}>Pitch deck</a>
        </li>
      </ul>
    </footer>
  );
}
