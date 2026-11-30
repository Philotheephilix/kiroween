import { readFromCache } from './cache.js';
import { parseManifest } from './disk.js';
import { NPM_REGISTRY, proxyHint, tarballUrl } from './registry.js';
import { parseSri, shasumToSri, sriOf, strongest, verifySri } from './sri.js';
import { extractFile, indexTarball, inflateTarball, inflateTarballSync } from './tarball.js';
import type { InflatedTar, TarballIndex, TarOptions } from './tarball.js';
import type { Body, FileFingerprint, LedgerEntry, ReanimationReason, RegistryClient, VersionManifest } from './types.js';

/**
 * Dead sources → the true body. Bytes are trusted only after they verify
 * against an integrity string: the ledger's, or (when the ledger records none
 * and we are online) the registry's for that exact name@version.
 * Order: npm cache first, then the registry. Offline means no network at all.
 * Downloads come from the configured registry's origin only: a `resolved` (or
 * `dist.tarball`) URL elsewhere is replaced by the registry's canonical URL.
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
  /** Refuse tarballs that inflate beyond this many bytes (default 1 GiB: tarball.ts MAX_INFLATED_BYTES). */
  maxInflatedBytes?: number;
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

/** No HTTP answer at all (DNS, connect, timeout), as opposed to a status the registry sent. */
function unanswered(error: unknown): boolean {
  return !(typeof error === 'object' && error !== null && 'status' in error) && !(error instanceof Error && error.name === 'RegistryRefusal');
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * Where to download name@version from. The scanner only ever requests the
 * configured registry's origin (scheme, host, port): a URL the lockfile or a
 * manifest names on any other host is replaced by the registry's canonical
 * tarball URL. The integrity still pins the bytes, so nothing is lost, and a
 * lockfile cannot point the scanner at an internal address.
 */
function registryDownload(
  candidate: string | undefined,
  registryUrl: string,
  name: string,
  version: string,
  what: string,
): { url: string; note?: string } {
  const canonical = tarballUrl(registryUrl, name, version);
  if (!isHttpUrl(candidate)) return { url: canonical };
  const url = viaConfiguredRegistry(candidate, registryUrl);
  const origin = originOf(url);
  if (origin !== undefined && origin === originOf(registryUrl)) return { url };
  return {
    url: canonical,
    note: `${what} ${candidate} is not on the configured registry ${registryUrl}; the tarball was downloaded from ${canonical} instead (the integrity pins the bytes)`,
  };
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
  let download: { url: string; note?: string } | undefined;
  if (integrity === undefined) {
    if (!registry) {
      fail('NO_INTEGRITY', `The ledger records no integrity for ${id} and --offline forbids asking the registry which bytes are canonical.`);
    }
    let manifest: VersionManifest | undefined;
    try {
      manifest = await registry.versionManifest(name, version);
    } catch (error) {
      fail('FETCH_FAILED', `Could not fetch the registry manifest of ${id}: ${errorText(error)}${unanswered(error) ? proxyHint() : ''}`);
    }
    if (!manifest) fail('NOT_FOUND', `The registry ${registry.registryUrl} has no ${id}.`);
    const published = manifest.dist.integrity ?? (manifest.dist.shasum ? shasumToSri(manifest.dist.shasum) : undefined);
    if (published === undefined || parseSri(published).length === 0) {
      fail('NO_INTEGRITY', `Neither the ledger nor the registry records a usable integrity for ${id}.`);
    }
    integrity = published;
    notes.push('the ledger records no integrity; the registry integrity for this exact version was used');
    download = registryDownload(manifest.dist.tarball, registry.registryUrl, name, version, 'the registry manifest names the tarball URL');
  } else if (registry) {
    download = registryDownload(target.resolved, registry.registryUrl, name, version, 'the ledger resolves this package to');
  }
  const downloadUrl = download?.url;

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
      if (typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 404) {
        fail('NOT_FOUND', `The registry has no tarball for ${id} at ${downloadUrl}.`);
      }
      fail('FETCH_FAILED', `Could not download ${downloadUrl}: ${errorText(error)}${unanswered(error) ? proxyHint() : ''}`);
    }
    if (!verifySri(tgz, integrity)) {
      const actual = sriOf(tgz, strongest(parseSri(integrity)));
      if (target.integrity === undefined || integrity !== target.integrity) {
        // The ledger vouched for nothing here: the registry contradicts itself.
        // That is a transport/registry fault, not evidence against the ledger.
        fail('FETCH_FAILED', `The registry served ${actual} for ${id} from ${downloadUrl}, which does not match its own published integrity ${integrity}.`);
      }
      const redirected = download?.note ? ` The ledger resolves it to ${target.resolved ?? 'another host'}, off the configured registry: if that host serves a different package under this name, point --registry at it.` : '';
      fail('INTEGRITY_MISMATCH', `The tarball downloaded for ${id} from ${downloadUrl} is ${actual}, but the ledger integrity is ${integrity}${poisonedHint}.${redirected}`);
    }
    source = 'registry';
    if (download?.note) notes.push(download.note);
    if (cached.poisoned) notes.push(`${NOTE_CACHE_POISONED}; the tarball was re-downloaded and verified`);
  }

  // 6. Read the verified tarball the way npm extracts it: inflated once, within the size caps.
  const options: TarOptions = { ...AS_INSTALLED, maxInflatedBytes: deps.maxInflatedBytes };
  let tar: InflatedTar;
  let index: TarballIndex;
  let manifestBytes: Buffer | undefined;
  try {
    tar = await inflateTarball(tgz, options);
    index = indexTarball(tar, options);
    manifestBytes = index.files.has('package.json') ? extractFile(tar, 'package.json', options) : undefined;
  } catch (error) {
    fail('CORRUPT_TARBALL', `The verified tarball of ${id} could not be read: ${errorText(error)}`);
  }
  notes.push(...summariseSkipped(index.skipped));
  const manifest = manifestBytes ? parseManifest(manifestBytes) : undefined;
  if (!manifest) notes.push('the tarball has no readable package.json');

  const files = index.files;
  const readInflated = inflatedReader(tgz, tar, options);
  return {
    name,
    version,
    integrity,
    source,
    files,
    manifest: manifest ?? {},
    read: (file: string) => (files.has(file) ? readInflated(file) : undefined),
    notes,
  };
}

/**
 * Body.read keeps only the compressed tarball alive. The inflated archive is
 * held through a WeakRef, so repeated reads (bundled packages, diffs) skip
 * re-inflating while the garbage collector may still reclaim it at any time.
 * A re-inflation knows the exact size, so it allocates exactly once.
 */
function inflatedReader(tgz: Buffer, inflated: InflatedTar, options: TarOptions): (file: string) => Buffer | undefined {
  const inflatedSize = inflated.bytes.length;
  let cache = new WeakRef(inflated);
  return (file) => {
    let tar = cache.deref();
    if (!tar) {
      tar = inflateTarballSync(tgz, { ...options, inflatedSize });
      cache = new WeakRef(tar);
    }
    return extractFile(tar, file, options);
  };
}

// ───────────────────────────── bundled dependencies ─────────────────────────────

/** "node_modules/a/node_modules/@s/b" → "node_modules/a"; undefined at the top level. */
function parentPackagePath(entryPath: string): string | undefined {
  const at = entryPath.lastIndexOf('/node_modules/');
  return at < 0 ? undefined : entryPath.slice(0, at);
}

/**
 * A bundled dependency (lockfile `inBundle`) has no body of its own: npm
 * installs it from inside the tarball of the nearest ancestor that is not
 * itself bundled, and that copy may legitimately differ from the dependency's
 * standalone registry tarball (npm, for one, trims the packages it bundles).
 * Returns that ancestor's lockfile path and the bundled package's folder inside
 * its body, or undefined when `entryPath` is not bundled inside another package.
 */
export function locateBundle(
  entryPath: string,
  entryAt: (lockPath: string) => Pick<LedgerEntry, 'inBundle'> | undefined,
): { bundler: string; subpath: string } | undefined {
  if (entryAt(entryPath)?.inBundle !== true) return undefined;
  for (let parent = parentPackagePath(entryPath); parent !== undefined; parent = parentPackagePath(parent)) {
    const entry = entryAt(parent);
    if (!entry) return undefined;
    if (entry.inBundle !== true) return { bundler: parent, subpath: entryPath.slice(parent.length + 1) };
  }
  return undefined;
}

/**
 * The true body of a package bundled inside `bundler`'s verified body: the
 * files under `subpath/`, re-rooted. Undefined when the bundler's tarball does
 * not carry a package there.
 */
export function bundledBody(bundler: Body, subpath: string, identity: { name: string; version: string }): Body | undefined {
  const prefix = `${subpath}/`;
  const files = new Map<string, FileFingerprint>();
  for (const [file, fingerprint] of bundler.files) {
    if (file.startsWith(prefix)) files.set(file.slice(prefix.length), fingerprint);
  }
  if (!files.has('package.json')) return undefined;
  const manifestBytes = bundler.read(`${prefix}package.json`);
  return {
    name: identity.name,
    version: identity.version,
    integrity: bundler.integrity,
    source: bundler.source,
    files,
    manifest: (manifestBytes && parseManifest(manifestBytes)) ?? {},
    read: (file: string) => (files.has(file) ? bundler.read(`${prefix}${file}`) : undefined),
    notes: [`bundled inside ${bundler.name}@${bundler.version}: the true body is ${prefix} in that verified tarball`],
  };
}
