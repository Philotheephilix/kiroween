/**
 * Build-time facts written by scripts/pack-cli.mjs: the packed tarball
 * (release.json) and the finding catalogue (catalogue.json). Read with fs at
 * build time so a missing or placeholder file degrades the page instead of
 * breaking the build.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Release {
  version: string;
  /** Versioned file name in /downloads, e.g. dependency-guard-0.1.0.tgz. */
  file: string;
  /** Stable alias in /downloads: dependency-guard-latest.tgz. */
  latest: string;
  /** sha512 SRI of the tarball bytes. */
  integrity: string;
  size: number;
  builtAt: string;
  /** Whether registry.npmjs.org served the package name at build time (null: could not tell). */
  onRegistry: boolean | null;
}

export type Severity = 'critical' | 'warn' | 'info';

export interface CatalogueEntry {
  code: string;
  organ: string;
  severity: Severity;
  meaning: string;
  remedy: string;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(join(process.cwd(), 'app', file), 'utf8'));
  } catch {
    return undefined;
  }
}

function isRelease(value: unknown): value is Release {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.version === 'string' &&
    typeof r.file === 'string' &&
    typeof r.latest === 'string' &&
    typeof r.integrity === 'string' &&
    r.integrity.startsWith('sha512-') &&
    typeof r.size === 'number' &&
    typeof r.builtAt === 'string'
  );
}

/** The packed release, or null when the build ran without one (placeholder). */
export function loadRelease(): Release | null {
  const value = readJson('release.json');
  if (!isRelease(value)) return null;
  return { ...value, onRegistry: typeof value.onRegistry === 'boolean' ? value.onRegistry : null };
}

const SEVERITIES: readonly string[] = ['critical', 'warn', 'info'];

/** The finding catalogue from the built CLI, or [] when it is unavailable. */
export function loadCatalogue(): CatalogueEntry[] {
  const value = readJson('catalogue.json');
  if (!Array.isArray(value)) return [];
  return value.filter(
    (e): e is CatalogueEntry =>
      typeof e === 'object' &&
      e !== null &&
      typeof e.code === 'string' &&
      typeof e.organ === 'string' &&
      SEVERITIES.includes(e.severity) &&
      typeof e.meaning === 'string' &&
      typeof e.remedy === 'string',
  );
}

/** 83982 → "84.0 kB" (SI, like npm). */
export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}
