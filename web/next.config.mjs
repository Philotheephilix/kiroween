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

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  basePath,
  trailingSlash: true,
  images: { unoptimized: true },
  poweredByHeader: false,
  reactStrictMode: true,
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
};

export default nextConfig;
