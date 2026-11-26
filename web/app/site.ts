/** Facts about the site and the project that several sections share. */

/** "" locally, "/kiroween" on GitHub Pages (next.config.mjs sets it from PAGES_BASE_PATH). */
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? '';

/** Where the site is published; the page swaps in the real origin once it loads. */
export const SITE_ORIGIN = 'https://philotheephilix.github.io';

export const REPO_URL = 'https://github.com/Philotheephilix/kiroween';
export const POWER_URL = `${REPO_URL}/tree/main/kiro-power`;
export const PACKAGE_NAME = 'dependency-guard';
export const BINARY = 'depguard';

/** A path inside the site, with the base path that raw <a href>s need. */
export function sitePath(path: string): string {
  return `${BASE_PATH}${path}`;
}

export function repoFile(path: string): string {
  return `${REPO_URL}/blob/main/${path}`;
}

export function repoTree(path: string): string {
  return `${REPO_URL}/tree/main/${path}`;
}

/** The package as documentation names it: pinned to the packed version when one is known. */
export function packageSpec(version?: string | null): string {
  return version ? `${PACKAGE_NAME}@${version}` : PACKAGE_NAME;
}
