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

/** Reads and parses `<dir>/package.json` without following a link at the last step; undefined if missing or unparseable. */
export function readManifest(dir: string): PackageManifest | undefined {
  const bytes = readInside(path.resolve(dir), 'package.json');
  return bytes ? parseManifest(bytes) : undefined;
}

// ───────────────────────────── the node_modules census ─────────────────────────────

/**
 * What one entry of a node_modules tree is, as seen without following links:
 *  - `package`: a real directory holding an entry named package.json;
 *  - `directory`: a real directory without package.json that holds more than a
 *    nested node_modules (Node still loads its index.js);
 *  - `file` / `special`: a regular file, or a FIFO, socket or device, sitting
 *    directly in a node_modules or scope folder (require('x') tries x, x.js,
 *    x.json and x.node there before the folder x/);
 *  - `symlink`: a symbolic link where a package folder would be;
 *  - `folder-link`: a scope folder, a package's own node_modules folder, a
 *    store entry's node_modules or a .bin folder that is a symbolic link;
 *  - `bin`: one entry of a node_modules/.bin folder.
 */
export type CensusKind = 'package' | 'directory' | 'file' | 'special' | 'symlink' | 'folder-link' | 'bin';

export interface CensusEntry {
  /** POSIX path relative to the project root, e.g. "node_modules/@s/x" or "node_modules/.bin/tsc". */
  id: string;
  kind: CensusKind;
  /** The text of a symbolic link (symlink, folder-link, and bin entries that are links). Never followed. */
  link?: string;
  /** `directory`: the non-dot names it holds besides node_modules, sorted. */
  holds?: string[];
  /** `bin` entries that are not links: what they are instead. */
  what?: 'file' | 'directory' | 'special';
}

function readdirSorted(dir: string): Dirent[] | undefined {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort(byName);
  } catch {
    return undefined;
  }
}

function readlinkOrEmpty(file: string): string {
  try {
    return readlinkSync(file);
  } catch {
    return '';
  }
}

/** Is every component of `rel` (POSIX, under `base`) a real directory, never a link? */
function realDirectoryChain(base: string, rel: string): boolean {
  let current = base;
  for (const segment of rel.split('/')) {
    current = path.join(current, segment);
    try {
      if (!lstatSync(current).isDirectory()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * The census: every entry of every node_modules tree Node can resolve from,
 * as POSIX ids relative to `root`, sorted. The trees are `<root>/node_modules`,
 * `<tree>/node_modules` for each folder in `trees` (workspace folders, reached
 * only through real directories), the own node_modules of every package
 * folder at any depth (scoped ones included), and, for npm's linked install
 * strategy, `node_modules/.store/<key>/node_modules` of every store entry and
 * `node_modules/.store/node_modules`. A folder without package.json is
 * descended into as well, since Node resolves from its node_modules too.
 *
 * Read-only and link-free: links are recorded with their text, never followed
 * (only `<root>/node_modules` itself is opened as given). Dot entries other
 * than `.bin` and the root's `.store` are not listed (`.package-lock.json`,
 * `.cache`, `.vite`, generated `.prisma`); neither are dot entries of scope and
 * .bin folders. On Windows, npm writes cmd-shims (regular files) into .bin, so
 * .bin folders are only listed on POSIX systems.
 *
 * Cost: one readdir per node_modules, scope, .bin and package folder.
 */
export function surveyNodeModules(root: string, trees: readonly string[] = []): CensusEntry[] {
  const base = path.resolve(root);
  const out: CensusEntry[] = [];
  const visited = new Set<string>();

  const modules = (absolute: string, id: string, top: boolean): void => {
    if (visited.has(id)) return;
    visited.add(id);
    for (const dirent of readdirSorted(absolute) ?? []) {
      const name = dirent.name;
      const childAbsolute = path.join(absolute, name);
      const childId = `${id}/${name}`;
      if (name.startsWith('.')) {
        if (name === '.bin') bins(childAbsolute, childId, dirent);
        else if (name === '.store' && top && dirent.isDirectory()) store(childAbsolute, childId);
        continue;
      }
      if (name.startsWith('@') && dirent.isDirectory()) {
        for (const scoped of readdirSorted(childAbsolute) ?? []) {
          if (!scoped.name.startsWith('.')) entry(path.join(childAbsolute, scoped.name), `${childId}/${scoped.name}`, scoped);
        }
        continue;
      }
      if (name.startsWith('@') && dirent.isSymbolicLink()) {
        out.push({ id: childId, kind: 'folder-link', link: readlinkOrEmpty(childAbsolute) });
        continue;
      }
      entry(childAbsolute, childId, dirent);
    }
  };

  const entry = (absolute: string, id: string, dirent: Dirent): void => {
    if (dirent.isSymbolicLink()) out.push({ id, kind: 'symlink', link: readlinkOrEmpty(absolute) });
    else if (dirent.isDirectory()) folder(absolute, id);
    else if (dirent.isFile()) out.push({ id, kind: 'file' });
    else out.push({ id, kind: 'special' });
  };

  const folder = (absolute: string, id: string): void => {
    let names: string[];
    try {
      names = readdirSync(absolute).sort();
    } catch {
      return;
    }
    if (names.includes('package.json')) out.push({ id, kind: 'package' });
    else {
      const holds = names.filter((n) => n !== 'node_modules' && !n.startsWith('.'));
      if (holds.length > 0) out.push({ id, kind: 'directory', holds });
    }
    if (names.includes('node_modules')) nested(path.join(absolute, 'node_modules'), `${id}/node_modules`);
  };

  /** A node_modules folder below a package (or a store entry): a link is an anomaly, a directory a tree. */
  const nested = (absolute: string, id: string): void => {
    let stat;
    try {
      stat = lstatSync(absolute);
    } catch {
      return;
    }
    if (stat.isSymbolicLink()) out.push({ id, kind: 'folder-link', link: readlinkOrEmpty(absolute) });
    else if (stat.isDirectory()) modules(absolute, id, false);
  };

  const bins = (absolute: string, id: string, dirent: Dirent): void => {
    if (process.platform === 'win32') return;
    if (dirent.isSymbolicLink()) {
      out.push({ id, kind: 'folder-link', link: readlinkOrEmpty(absolute) });
      return;
    }
    if (!dirent.isDirectory()) return;
    for (const bin of readdirSorted(absolute) ?? []) {
      if (bin.name.startsWith('.')) continue;
      const binAbsolute = path.join(absolute, bin.name);
      const binId = `${id}/${bin.name}`;
      if (bin.isSymbolicLink()) out.push({ id: binId, kind: 'bin', link: readlinkOrEmpty(binAbsolute) });
      else out.push({ id: binId, kind: 'bin', what: bin.isFile() ? 'file' : bin.isDirectory() ? 'directory' : 'special' });
    }
  };

  /** npm's linked strategy: .store/<name>@<version>-<hash>/node_modules (scoped: .store/@s/<n>@<v>-<hash>/…). */
  const store = (absolute: string, id: string): void => {
    for (const dirent of readdirSorted(absolute) ?? []) {
      const childAbsolute = path.join(absolute, dirent.name);
      const childId = `${id}/${dirent.name}`;
      if (dirent.name === 'node_modules') {
        // Node resolves .store/node_modules from every store package (undeclared requires).
        nested(childAbsolute, childId);
      } else if (dirent.name.startsWith('.') || !dirent.isDirectory()) {
        continue;
      } else if (dirent.name.startsWith('@')) {
        for (const key of readdirSorted(childAbsolute) ?? []) {
          if (key.isDirectory() && !key.name.startsWith('.')) nested(path.join(childAbsolute, key.name, 'node_modules'), `${childId}/${key.name}/node_modules`);
        }
      } else {
        nested(path.join(childAbsolute, 'node_modules'), `${childId}/node_modules`);
      }
    }
  };

  modules(path.join(base, 'node_modules'), 'node_modules', true);
  for (const tree of [...new Set(trees)].sort()) {
    // Containment by path.relative too: on Windows a "\\" inside a segment is a separator (DG-SEC-10).
    if (tree === '' || !safeSegments(tree) || /[\\:]/.test(tree) || !realDirectoryChain(base, tree)) continue;
    const folder = path.join(base, ...tree.split('/'));
    const rel = path.relative(base, folder);
    if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
    nested(path.join(folder, 'node_modules'), `${tree}/node_modules`);
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Every package folder (a real directory with a package.json entry) in the
 * census of `<root>/node_modules`, as sorted POSIX ids relative to root.
 */
export function listInstalledPackages(root: string): string[] {
  return surveyNodeModules(root)
    .filter((entry) => entry.kind === 'package')
    .map((entry) => entry.id);
}
