/**
 * Static export for GitHub Pages. PAGES_BASE_PATH is the repository sub-path
 * ("/kiroween" on Pages, "" locally); raw <a href>s read it as NEXT_PUBLIC_BASE_PATH.
 */
function normaliseBasePath(value) {
  const trimmed = (value ?? '').trim().replace(/\/+$/, '');
  if (trimmed === '') return '';
  if (!/^\/[A-Za-z0-9._~\-/]*$/.test(trimmed)) {
    throw new Error(`PAGES_BASE_PATH must look like "/kiroween", got ${JSON.stringify(value)}`);
  }
  return trimmed;
}

const basePath = normaliseBasePath(process.env.PAGES_BASE_PATH);

/**
 * The origin the site is served from, for canonical and Open Graph URLs:
 * SITE_ORIGIN if set, else the Vercel production domain on Vercel builds,
 * else GitHub Pages.
 */
function siteOrigin() {
  const explicit = (process.env.SITE_ORIGIN ?? '').trim().replace(/\/+$/, '');
  if (/^https:\/\/[A-Za-z0-9.-]+$/.test(explicit)) return explicit;
  const vercel = (process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL ?? '').trim();
  if (/^[A-Za-z0-9.-]+$/.test(vercel)) return `https://${vercel}`;
  return 'https://philotheephilix.github.io';
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  basePath,
  trailingSlash: true,
  images: { unoptimized: true },
  poweredByHeader: false,
  reactStrictMode: true,
  env: { NEXT_PUBLIC_BASE_PATH: basePath, NEXT_PUBLIC_SITE_ORIGIN: siteOrigin() },
};

export default nextConfig;
