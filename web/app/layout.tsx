import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import '@fontsource-variable/fira-code/wght.css';
import './globals.css';
import { BASE_PATH, SITE_ORIGIN } from './site.ts';

const TITLE = 'Dependency Guard: verify what’s installed, before it runs';
const DESCRIPTION =
  'Dependency Guard rebuilds every npm package’s published body from your lockfile, npm cache and registry. Then an autopsy crew rules each copy in node_modules: ALIVE or MONSTER.';

export const metadata: Metadata = {
  // Origin only: Next prefixes file-based images (opengraph-image.png) with the base path itself.
  metadataBase: new URL(SITE_ORIGIN),
  title: TITLE,
  description: DESCRIPTION,
  applicationName: 'Dependency Guard',
  keywords: ['npm', 'node_modules', 'supply chain', 'integrity', 'tamper detection', 'lockfile', 'provenance', 'MCP', 'Kiro', 'GitHub Action'],
  alternates: { canonical: `${BASE_PATH}/` },
  openGraph: {
    type: 'website',
    siteName: 'Dependency Guard',
    title: TITLE,
    description: DESCRIPTION,
    url: `${BASE_PATH}/`,
    locale: 'en_US',
  },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  themeColor: '#14281d',
  colorScheme: 'dark',
};

// Marks that scripts run, so the replay terminal can hide its server-rendered
// final frame until it starts typing (no flash of the whole transcript).
const JS_FLAG = "document.documentElement.classList.add('js')";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // JS_FLAG adds class="js" before hydration, on purpose.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: JS_FLAG }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
