'use client';

/**
 * The site's origin inside a copyable command. Rendered as the published
 * origin, then swapped for the origin the page is actually served from, so a
 * mirror or a local preview hands out URLs that work there.
 */
import { useEffect, useState } from 'react';

export function SiteOrigin({ fallback }: { fallback: string }) {
  const [origin, setOrigin] = useState(fallback);
  useEffect(() => {
    if (/^https?:$/.test(window.location.protocol)) setOrigin(window.location.origin);
  }, []);
  return <>{origin}</>;
}
