import { readFromCache } from './cache.js';
import { parseManifest } from './disk.js';
import { NPM_REGISTRY, tarballUrl } from './registry.js';
import { parseSri, shasumToSri, sriOf, strongest, verifySri } from './sri.js';
import { extractFile, gunzipTarball, indexTarball } from './tarball.js';
import type { TarballIndex, TarOptions } from './tarball.js';
import type { Body, ReanimationReason, RegistryClient, VersionManifest } from './types.js';

/**
 * Dead sources → the true body. Bytes are trusted only after they verify
 * against an integrity string: the ledger's, or (when the ledger records none
 * and we are online) the registry's for that exact name@version.
 * Order: npm cache first, then the registry. Offline means no network at all.
 */

export class ReanimationError extends Error {
  override name = 'ReanimationError';
  readonly reason: ReanimationReason;
  constructor(reason: ReanimationReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface ReanimateTarget {
  name: string;
  version: string;
  integrity?: string;
  resolved?: string;
}

export interface ReanimateDeps {
  /** npm cache root (the directory containing `_cacache`). */
  cacheDir: string;
  /** null ⇒ offline: zero network requests. */
  registry: RegistryClient | null;
}

/** Every Body note about a cache entry that failed verification starts with this. */
export const NOTE_CACHE_POISONED = 'npm cache entry failed integrity';

/** The body is what npm installs from the tarball, so read it the way npm extracts it. */
const AS_INSTALLED: TarOptions = { npmExtract: true };

function fail(reason: ReanimationReason, message: string): never {
  throw new ReanimationError(reason, message);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isHttpUrl(url: string | undefined): url is string {
  return url !== undefined && /^https?:\/\//i.test(url);
}

/**
 * npm (replace-registry-host=npmjs, its default) fetches registry.npmjs.org
 * tarballs from the configured registry instead. Doing the same also upgrades
 * plain-http npmjs URLs to the configured (https by default) registry.
 */
function viaConfiguredRegistry(resolved: string, registryUrl: string): string {
  const npmjs = /^https?:\/\/registry\.npmjs\.org\//i;
  return npmjs.test(resolved) ? resolved.replace(npmjs, `${registryUrl || NPM_REGISTRY}/`) : resolved;
}

function summariseSkipped(skipped: TarballIndex['skipped']): string[] {
  const notes: string[] = [];
  for (const reason of ['link', 'unsafe-path', 'empty-path'] as const) {
    const paths = skipped.filter((s) => s.reason === reason).map((s) => s.path);
    if (paths.length === 0) continue;
    const shown = paths.slice(0, 5).join(', ') + (paths.length > 5 ? `, … (${paths.length - 5} more)` : '');
    const what = reason === 'link' ? 'link entries npm does not extract' : `entries with an ${reason} npm would not extract there`;
    notes.push(`tarball holds ${paths.length} ${what}: ${shown}`);
  }
  return notes;
}

export async function reanimate(target: ReanimateTarget, deps: ReanimateDeps): Promise<Body> {
  const { name, version } = target;
  const id = `${name}@${version}`;
  const registry = deps.registry;
  const notes: string[] = [];

  // 1. Only tarballs have a published body.
  if (target.resolved !== undefined && !isHttpUrl(target.resolved)) {
    fail('NOT_REGISTRY_SOURCE', `${id} comes from ${target.resolved}, not a registry tarball; there is no published body to compare.`);
  }

  // 2. Which bytes are canonical?
  let integrity = target.integrity;
  if (integrity !== undefined && parseSri(integrity).length === 0) {
    notes.push(`ledger integrity "${integrity}" holds no usable sha512/384/256/1 hash; it was ignored`);
    integrity = undefined;
  }
  let downloadUrl: string | undefined;
  if (integrity === undefined) {
    if (!registry) {
      fail('NO_INTEGRITY', `The ledger records no integrity for ${id} and --offline forbids asking the registry which bytes are canonical.`);
    }
    let manifest: VersionManifest | undefined;
    try {
      manifest = await registry.versionManifest(name, version);
    } catch (error) {
      fail('FETCH_FAILED', `Could not fetch the registry manifest of ${id}: ${errorText(error)}`);
    }
    if (!manifest) fail('NOT_FOUND', `The registry ${registry.registryUrl} has no ${id}.`);
    const published = manifest.dist.integrity ?? (manifest.dist.shasum ? shasumToSri(manifest.dist.shasum) : undefined);
    if (published === undefined || parseSri(published).length === 0) {
      fail('NO_INTEGRITY', `Neither the ledger nor the registry records a usable integrity for ${id}.`);
    }
    integrity = published;
    notes.push('the ledger records no integrity; the registry integrity for this exact version was used');
    downloadUrl = isHttpUrl(manifest.dist.tarball) ? manifest.dist.tarball : tarballUrl(registry.registryUrl, name, version);
  } else if (registry) {
    downloadUrl = isHttpUrl(target.resolved)
      ? viaConfiguredRegistry(target.resolved, registry.registryUrl)
      : tarballUrl(registry.registryUrl, name, version);
  }

  // 3–5. Cache first, then the registry; bytes count only once verified.
  const cached = readFromCache(deps.cacheDir, integrity);
  let tgz: Buffer;
  let source: Body['source'];
  if (cached.data) {
    tgz = cached.data;
    source = 'cache';
    if (cached.poisoned) notes.push(`${NOTE_CACHE_POISONED}; another verified cache entry was used`);
  } else {
    const poisonedHint = cached.poisoned ? ' (an npm cache entry for it exists but failed verification)' : '';
    if (!registry || downloadUrl === undefined) {
      fail('OFFLINE_CACHE_MISS', `The npm cache does not hold a verified tarball for ${id}${poisonedHint}, and --offline forbids downloading it.`);
    }
    try {
      tgz = await registry.tarball(downloadUrl);
    } catch (error) {
      if ((error as { status?: unknown }).status === 404) {
        fail('NOT_FOUND', `The registry has no tarball for ${id} at ${downloadUrl}.`);
      }
      fail('FETCH_FAILED', `Could not download ${downloadUrl}: ${errorText(error)}`);
    }
    if (!verifySri(tgz, integrity)) {
      const actual = sriOf(tgz, strongest(parseSri(integrity)));
      fail('INTEGRITY_MISMATCH', `The tarball downloaded for ${id} from ${downloadUrl} is ${actual}, but the expected integrity is ${integrity}${poisonedHint}.`);
    }
    source = 'registry';
    if (cached.poisoned) notes.push(`${NOTE_CACHE_POISONED}; the tarball was re-downloaded and verified`);
  }

  // 6. Read the verified tarball the way npm extracts it.
  let index: TarballIndex;
  let manifestBytes: Buffer | undefined;
  try {
    const tar = gunzipTarball(tgz);
    index = indexTarball(tar, AS_INSTALLED);
    manifestBytes = index.files.has('package.json') ? extractFile(tar, 'package.json', AS_INSTALLED) : undefined;
  } catch (error) {
    fail('CORRUPT_TARBALL', `The verified tarball of ${id} could not be read: ${errorText(error)}`);
  }
  notes.push(...summariseSkipped(index.skipped));
  const manifest = manifestBytes ? parseManifest(manifestBytes) : undefined;
  if (!manifest) notes.push('the tarball has no readable package.json');

  const files = index.files;
  return {
    name,
    version,
    integrity,
    source,
    files,
    manifest: manifest ?? {},
    read: (file: string) => (files.has(file) ? extractFile(tgz, file, AS_INSTALLED) : undefined),
    notes,
  };
}
