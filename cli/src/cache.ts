import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { MAX_TARBALL_BYTES } from './registry.js';
import { parseSri, verifySri } from './sri.js';
import type { Algorithm, Hash } from './sri.js';

/**
 * Read-only lookup in npm's content-addressed cache (cacache, content-v2).
 * Content lives at `<cache>/_cacache/content-v2/<algo>/<hex[0..2]>/<hex[2..4]>/<hex[4..]>`.
 * Nothing here ever writes to the cache.
 */

const ORDER: readonly Algorithm[] = ['sha512', 'sha384', 'sha256', 'sha1'];

function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key] ?? env[key.toUpperCase()];
  return value !== undefined && value !== '' ? value : undefined;
}

/**
 * npm's cache root (the directory that contains `_cacache`):
 * `npm_config_cache`, else `%LOCALAPPDATA%/npm-cache` on Windows, else `~/.npm`.
 */
export function defaultCacheDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const configured = envValue(env, 'npm_config_cache');
  if (configured) return configured;
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? env.LocalAppData ?? path.win32.join(home, 'AppData', 'Local');
    return path.win32.join(localAppData, 'npm-cache');
  }
  return path.posix.join(home, '.npm');
}

/** Where cacache stores the content addressed by `hash`. */
export function cachePathFor(cacheDir: string, hash: Hash): string {
  const hex = hash.digest.toString('hex');
  return path.join(cacheDir, '_cacache', 'content-v2', hash.algorithm, hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
}

/**
 * A content file larger than any tarball the registry client would download
 * (512 MiB) is never read into memory: no real npm tarball is near that size.
 */
function readIfPresent(file: string, maxBytes: number): Buffer | undefined {
  try {
    if (statSync(file).size > maxBytes) return undefined;
    return readFileSync(file);
  } catch {
    // Missing, a directory, unreadable: none of these is content we can use.
    return undefined;
  }
}

/**
 * Looks up the tarball for `integrity`, trying every parsed hash strongest
 * first. Bytes are accepted only if they verify against the whole SRI string
 * (its strongest algorithm). `poisoned` is true when some content file existed
 * but failed that verification.
 */
export function readFromCache(cacheDir: string, integrity: string, maxBytes: number = MAX_TARBALL_BYTES): { data?: Buffer; poisoned: boolean } {
  const hashes = parseSri(integrity).sort((a, b) => ORDER.indexOf(a.algorithm) - ORDER.indexOf(b.algorithm));
  let poisoned = false;
  for (const hash of hashes) {
    const data = readIfPresent(cachePathFor(cacheDir, hash), maxBytes);
    if (data === undefined) continue;
    if (verifySri(data, integrity)) return { data, poisoned };
    poisoned = true;
  }
  return { poisoned };
}
