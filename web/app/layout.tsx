import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/im-fell-english/400.css';
import '@fontsource/im-fell-english/400-italic.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import './globals.css';
import { BASE_PATH, SITE_ORIGIN } from './site.ts';

const TITLE = 'Dependency Guard · an autopsy for node_modules';
const DESCRIPTION =
  "Your lockfile verifies the download. Nothing verifies what's on your disk now. Dependency Guard rebuilds every npm package from its published sources, and an autopsy crew rules each copy in node_modules ALIVE or a MONSTER.";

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
  themeColor: '#0b0c0a',
  colorScheme: 'dark',
};

// Marks that scripts run, so the replay terminal can hide its server-rendered
// final frame until it starts typing (no flash of the whole transcript).
const JS_FLAG = "document.documentElement.classList.add('js')";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: JS_FLAG }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
