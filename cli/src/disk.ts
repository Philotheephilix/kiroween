import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { FileFingerprint, InstalledBody, PackageManifest } from './types.js';

/**
 * What actually lies on disk. Read-only, and never follows a symbolic link:
 * links are recorded, regular files are fingerprinted, everything else is ignored.
 */

/** O_NOFOLLOW refuses a link swapped in after readdir; O_NONBLOCK keeps a FIFO from hanging us. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
/** Files above this size are hashed in chunks instead of being read whole. */
const CHUNKED_ABOVE = 16 * 1024 * 1024;
const CHUNK = 1024 * 1024;
/** Files hashed concurrently within one package. */
const PARALLEL_READS = 8;

function byName(a: Dirent, b: Dirent): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

interface Hashed {
  fingerprint: FileFingerprint;
  /** Kept only for package.json, which we parse. */
  bytes?: Buffer;
}

/** Hashes one regular file without following links. undefined if it is not (or no longer) a regular file. */
async function hashFile(file: string, keepBytes: boolean): Promise<Hashed | undefined> {
  let handle;
  try {
    handle = await open(file, OPEN_FLAGS);
  } catch {
    return undefined;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return undefined;
    if (stat.size <= CHUNKED_ABOVE || keepBytes) {
      const bytes = await handle.readFile();
      const fingerprint = { sha512: createHash('sha512').update(bytes).digest('hex'), size: bytes.length };
      return keepBytes ? { fingerprint, bytes } : { fingerprint };
    }
    const hash = createHash('sha512');
    const buffer = Buffer.allocUnsafe(CHUNK);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, CHUNK, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
    return { fingerprint: { sha512: hash.digest('hex'), size } };
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/** Strips a UTF-8 BOM and parses a JSON object, or undefined. */
export function parseManifest(bytes: Buffer): PackageManifest | undefined {
  try {
    const text = bytes.toString('utf8');
    const value: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as PackageManifest) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Validates a package-relative POSIX path: relative, no empty, `.` or `..`
 * segment, no NUL, no backslash-smuggled `..`. Returns its segments or undefined.
 */
function safeSegments(file: string): string[] | undefined {
  if (file === '' || file.includes('\0') || file.startsWith('/') || /^[A-Za-z]:/.test(file)) return undefined;
  const segments = file.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return undefined;
    if (segment.includes('\\') && (path.sep === '\\' || segment.split('\\').includes('..'))) return undefined;
    // On Windows "name:stream" would open an alternate data stream.
    if (path.sep === '\\' && segment.includes(':')) return undefined;
  }
  return segments;
}

/**
 * Reads the current bytes of a package-relative file, refusing to traverse or
 * open a symbolic link at any depth, and refusing anything but a regular file.
 */
function readInside(dir: string, file: string): Buffer | undefined {
  const segments = safeSegments(file);
  if (!segments) return undefined;
  let current = dir;
  for (const segment of segments.slice(0, -1)) {
    current = path.join(current, segment);
    try {
      if (!lstatSync(current).isDirectory()) return undefined;
    } catch {
      return undefined;
    }
  }
  const target = path.join(dir, ...segments);
  let fd: number;
  try {
    fd = openSync(target, OPEN_FLAGS);
  } catch {
    return undefined;
  }
  try {
    if (!fstatSync(fd).isFile()) return undefined;
    return readFileSync(fd);
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** Runs `task` over `items` with at most `limit` in flight. */
async function forEachLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++] as T;
      await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Fingerprints one installed package directory. Regular files are hashed,
 * symbolic links are recorded (never followed), FIFOs, sockets and devices
 * are recorded as special (never opened), and the package's own
 * `node_modules/` folder (where npm puts nested and bundled packages) is
 * excluded. Returns undefined when `dir` is absent or is not a real directory.
 */
export async function readInstalled(dir: string): Promise<InstalledBody | undefined> {
  const root = path.resolve(dir);
  try {
    if (!(await lstat(root)).isDirectory()) return undefined;
  } catch {
    return undefined;
  }

  const regular: string[] = [];
  const symlinks: string[] = [];
  const special: string[] = [];
  const walk = async (absolute: string, relative: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(absolute, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort(byName);
    for (const entry of entries) {
      const rel = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isSymbolicLink()) symlinks.push(rel);
      else if (entry.isDirectory()) {
        if (relative === '' && entry.name === 'node_modules') continue;
        await walk(path.join(absolute, entry.name), rel);
      } else if (entry.isFile()) regular.push(rel);
      else special.push(rel);
    }
  };
  await walk(root, '');

  const hashed = new Map<string, FileFingerprint>();
  let manifestBytes: Buffer | undefined;
  await forEachLimited(regular, PARALLEL_READS, async (rel) => {
    const result = await hashFile(path.join(root, ...rel.split('/')), rel === 'package.json');
    if (!result) return;
    hashed.set(rel, result.fingerprint);
    if (rel === 'package.json') manifestBytes = result.bytes;
  });

  // Deterministic order: the walk order, not completion order.
  const files = new Map<string, FileFingerprint>();
  for (const rel of regular) {
    const fingerprint = hashed.get(rel);
    if (fingerprint) files.set(rel, fingerprint);
  }

  const body: InstalledBody = {
    dir: root,
    files,
    symlinks,
    special,
    read: (file: string) => readInside(root, file),
  };
  const manifest = manifestBytes ? parseManifest(manifestBytes) : undefined;
  if (manifest) body.manifest = manifest;
  return body;
}

function lstatOrUndefined(file: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(file);
  } catch {
    return undefined;
  }
}

function realDirectories(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .sort(byName);
  } catch {
    return [];
  }
}

/**
 * Every installed package under `<root>/node_modules`, scoped and nested, as
 * POSIX ids relative to root ("node_modules/a/node_modules/@s/b"), sorted.
 * Dot-entries and symbolic links (workspace links) are skipped; a directory
 * is a package iff it contains an entry named package.json.
 */
export function listInstalledPackages(root: string): string[] {
  const ids: string[] = [];
  const visit = (absolute: string, id: string): void => {
    if (!lstatOrUndefined(path.join(absolute, 'package.json'))) return;
    ids.push(id);
    scan(path.join(absolute, 'node_modules'), `${id}/node_modules`);
  };
  const scan = (modules: string, prefix: string): void => {
    for (const entry of realDirectories(modules)) {
      const absolute = path.join(modules, entry.name);
      if (entry.name.startsWith('@')) {
        for (const scoped of realDirectories(absolute)) {
          visit(path.join(absolute, scoped.name), `${prefix}/${entry.name}/${scoped.name}`);
        }
      } else {
        visit(absolute, `${prefix}/${entry.name}`);
      }
    }
  };
  scan(path.join(path.resolve(root), 'node_modules'), 'node_modules');
  return ids.sort();
}

/**
 * Symbolic links that sit where a package folder would (`node_modules/x`,
 * `node_modules/@s/x`, a symlinked scope `node_modules/@s`, and the same inside
 * nested node_modules of real packages), as POSIX ids relative to root, sorted.
 * Links are listed, never followed.
 */
export function listLinkedPackages(root: string): string[] {
  const ids: string[] = [];
  const linksIn = (modules: string): Dirent[] => {
    try {
      return readdirSync(modules, { withFileTypes: true })
        .filter((entry) => entry.isSymbolicLink() && !entry.name.startsWith('.'))
        .sort(byName);
    } catch {
      return [];
    }
  };
  const scan = (modules: string, prefix: string): void => {
    for (const link of linksIn(modules)) ids.push(`${prefix}/${link.name}`);
    for (const entry of realDirectories(modules)) {
      const absolute = path.join(modules, entry.name);
      if (entry.name.startsWith('@')) {
        for (const link of linksIn(absolute)) ids.push(`${prefix}/${entry.name}/${link.name}`);
        for (const scoped of realDirectories(absolute)) scan(path.join(absolute, scoped.name, 'node_modules'), `${prefix}/${entry.name}/${scoped.name}/node_modules`);
      } else {
        scan(path.join(absolute, 'node_modules'), `${prefix}/${entry.name}/node_modules`);
      }
    }
  };
  scan(path.join(path.resolve(root), 'node_modules'), 'node_modules');
  return ids.sort();
}

/** The text of the symbolic link at `file` (not followed), or undefined if it is not a link. */
export function linkTarget(file: string): string | undefined {
  try {
    return lstatSync(file).isSymbolicLink() ? readlinkSync(file) : undefined;
  } catch {
    return undefined;
  }
}
