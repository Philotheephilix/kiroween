import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { FileFingerprint } from './types.js';

/**
 * A read-only tar(.gz) reader that sees an npm tarball the way npm's own
 * extractor (node-tar, driven by pacote) does: same header decoding, same
 * pax / GNU long-name precedence, same "strip the first component" rule.
 * It never writes anything and never follows links (links are skipped).
 *
 * Header semantics mirrored from node-tar 7:
 *  - pax `x`/`X` and GNU `L`/`N` paths replace the header path (ustar prefix included);
 *  - a pax `g` (global) header contributes `size` but never `path`;
 *  - pending pax/GNU overrides apply only to real file-system entries, never to
 *    another meta header;
 *  - a type `0` entry whose path ends in `/` is a directory (old tar);
 *  - meta headers over 1 MiB are ignored.
 * Anything node-tar would skip in a way that desynchronises the stream
 * (bad checksum, unparseable numbers, a body with no usable header) is a
 * TarballError: we refuse to guess what npm extracted.
 */

export class TarballError extends Error {
  override name = 'TarballError';
}

export interface TarballIndex {
  /** Package-relative path → fingerprint. Regular files only; last entry wins. */
  files: Map<string, FileFingerprint>;
  skipped: { path: string; reason: 'unsafe-path' | 'link' | 'empty-path' }[];
}

export interface TarOptions {
  /**
   * Apply the renaming npm's extractor (pacote) performs on install: a
   * `.gitignore` file is installed as `.npmignore`, and dropped when a
   * `.npmignore` at the same path came earlier in the archive.
   * Default false: plain tar semantics.
   */
  npmExtract?: boolean;
}

const BLOCK = 512;
const ZERO_BLOCK = Buffer.alloc(BLOCK);
const MAX_META_ENTRY = 1024 * 1024;
/** Refuse to inflate beyond 2 GiB: no published package is that large. */
const MAX_TAR_BYTES = 2 ** 31 - 1;

const KNOWN_TYPES = new Set(['0', '', '1', '2', '3', '4', '5', '6', '7', 'g', 'x', 'A', 'D', 'I', 'K', 'L', 'M', 'N', 'S', 'V', 'X']);
/** Types that pending pax/GNU overrides may target (node-tar's normalFsTypes). */
const FS_TYPES = new Set(['0', '', '1', '2', '3', '4', '5', '6', '7', 'D']);
const META_TYPES = new Set(['g', 'x', 'X', 'L', 'N', 'K']);
const FILE_TYPES = new Set(['0', '7']);
const LINK_TYPES = new Set(['1', '2']);

interface Overrides {
  path?: string;
  linkpath?: string;
  size?: number;
}

interface Entry {
  /** Path as npm's extractor sees it, before the first component is stripped. */
  rawPath: string;
  /** Normalised typeflag: '0' file, '7' contiguous file, '1'/'2' links, '5' dir, … */
  type: string;
  /** The entry's bytes (a view into the tar buffer). */
  data: Buffer;
}

/** Returns the raw tar bytes, inflating gzip input. Throws TarballError on bad gzip. */
export function gunzipTarball(tgz: Buffer): Buffer {
  if (tgz.length >= 2 && tgz[0] === 0x1f && tgz[1] === 0x8b) {
    try {
      return gunzipSync(tgz, { maxOutputLength: MAX_TAR_BYTES });
    } catch (error) {
      throw new TarballError(`not a valid gzip stream: ${(error as Error).message}`);
    }
  }
  return tgz;
}

/** node-tar's decString: utf8, cut at the first NUL (same regex, same quirks). */
function decString(buf: Buffer, off: number, size: number): string {
  return buf.subarray(off, off + size).toString('utf8').replace(/\0.*/, '');
}

/**
 * node-tar's decNumber: base-256 (two's complement, 0x80 positive / 0xff
 * negative) when the high bit is set, else octal text.
 */
function decNumber(buf: Buffer, off: number, size: number): number | undefined {
  const first = buf[off] ?? 0;
  if (first & 0x80) {
    if (first !== 0x80 && first !== 0xff) throw new TarballError('invalid base-256 number in tar header');
    let value = 0n;
    for (let i = off + (first === 0x80 ? 1 : 0); i < off + size; i++) value = value * 256n + BigInt(buf[i] ?? 0);
    if (first === 0xff) value -= 1n << BigInt(8 * size);
    const result = Number(value);
    if (!Number.isSafeInteger(result)) throw new TarballError('tar header number out of range');
    return result;
  }
  const text = buf.subarray(off, off + size).toString('utf8').replace(/\0.*$/, '').trim();
  const value = parseInt(text, 8);
  return Number.isNaN(value) ? undefined : value;
}

/** node-tar treats a negative size as absent. */
function notNegative(n: number | undefined): number | undefined {
  return n === undefined || n < 0 ? undefined : n;
}

/** node-tar's pax record parser (naive line split, length-checked). */
function parsePax(body: Buffer, previous: Overrides | undefined): Overrides {
  const parsed: Overrides = {};
  for (const line of body.toString('utf8').replace(/\n$/, '').split('\n')) {
    const n = parseInt(line, 10);
    if (n !== Buffer.byteLength(line) + 1) continue;
    const kv = line.slice(`${n} `.length).split('=');
    const key = kv.shift();
    if (!key) continue;
    const value = kv.join('=').replace(/\0.*/, '');
    if (key === 'path') parsed.path = value;
    else if (key === 'linkpath') parsed.linkpath = value;
    else if (key === 'size') {
      const size = +value;
      if (size >= 0) {
        if (!Number.isSafeInteger(size)) throw new TarballError(`unusable pax size "${value}"`);
        parsed.size = size;
      }
    }
  }
  return { ...previous, ...parsed };
}

/**
 * Single pass over a raw tar buffer. Calls `visit` for every non-meta entry
 * that npm's parser would hand to its extractor, in archive order.
 */
function walkTar(tar: Buffer, visit: (entry: Entry) => void): void {
  let off = 0;
  let ex: Overrides | undefined;
  let gex: Overrides | undefined;
  let sawNullBlock = false;

  while (off + BLOCK <= tar.length) {
    const headerAt = off;
    let isNullBlock = tar.subarray(off, off + BLOCK).equals(ZERO_BLOCK);
    let sum = 8 * 0x20;
    let checksum: number | undefined;
    if (!isNullBlock) {
      for (let i = off; i < off + 148; i++) sum += tar[i] ?? 0;
      for (let i = off + 156; i < off + BLOCK; i++) sum += tar[i] ?? 0;
      checksum = decNumber(tar, off + 148, 12);
      isNullBlock = checksum === undefined && sum === 8 * 0x20;
    }
    if (isNullBlock) {
      if (sawNullBlock) return; // two null blocks: end of archive
      sawNullBlock = true;
      off += BLOCK;
      continue;
    }
    sawNullBlock = false;
    if (sum !== checksum) throw new TarballError(`tar header checksum failure at byte ${headerAt}`);

    const flagByte = tar[off + 156] ?? 0;
    const flag = flagByte === 0 ? '' : String.fromCharCode(flagByte);
    const forFs = FS_TYPES.has(flag);
    const e = forFs ? ex : undefined;
    const g = forFs ? gex : undefined;

    const name = decString(tar, off, 100);
    let size = notNegative(e?.size ?? g?.size ?? decNumber(tar, off + 124, 12)) ?? 0;
    let type = KNOWN_TYPES.has(flag) ? flag || '0' : 'unsupported';
    if (type === '0' && (e?.path ?? name).endsWith('/')) type = '5';
    if (type === '5') size = 0;
    const linkname = decString(tar, off + 157, 100);

    let headerPath = e?.path ?? name;
    if (tar.subarray(off + 257, off + 265).toString('latin1') === 'ustar\u000000') {
      const prefix = tar[off + 475] !== 0 ? decString(tar, off + 345, 155) : decString(tar, off + 345, 130);
      if (prefix) headerPath = `${prefix}/${headerPath}`;
    }

    off += BLOCK;

    // node-tar drops a header without a path, a link without a target, and a
    // non-link with a target, but then reads its body as headers. Harmless
    // only when there is no body.
    const isLink = LINK_TYPES.has(type);
    const linkProblem = isLink ? !linkname : linkname !== '' && type !== 'g' && type !== 'x';
    if (!headerPath || linkProblem) {
      if (size === 0) continue;
      throw new TarballError(`unusable tar header at byte ${headerAt}`);
    }

    const bodyEnd = off + size;
    if (bodyEnd > tar.length) throw new TarballError(`truncated tar entry at byte ${headerAt}`);
    const data = tar.subarray(off, bodyEnd);
    off += Math.ceil(size / BLOCK) * BLOCK;

    if (META_TYPES.has(type)) {
      if (size === 0 || size > MAX_META_ENTRY) continue;
      if (type === 'x' || type === 'X') ex = parsePax(data, ex);
      else if (type === 'g') gex = parsePax(data, gex);
      else if (type === 'L' || type === 'N') ex = { ...ex, path: data.toString('utf8').replace(/\0.*/, '') };
      else ex = { ...ex, linkpath: data.toString('utf8').replace(/\0.*/, '') };
      continue;
    }

    // ReadEntry re-applies the per-entry path, so it wins over the ustar prefix.
    const rawPath = e?.path ?? headerPath;
    ex = undefined;
    visit({ rawPath, type, data });
  }
  // A trailing partial block cannot hold an entry; node-tar only warns about it.
}

type PathVerdict = { path: string } | { reason: 'unsafe-path' | 'empty-path' };

function classifyEntryPath(raw: string): PathVerdict {
  if (raw.includes('\0') || raw.startsWith('/') || raw.startsWith('\\') || /^[A-Za-z]:/.test(raw)) {
    return { reason: 'unsafe-path' };
  }
  const rest = raw
    .split('/')
    .slice(1)
    .filter((segment) => segment !== '' && segment !== '.');
  // '..' anywhere is unsafe; so is a backslash-separated '..' (Windows separators).
  if (rest.some((segment) => segment === '..' || segment.split('\\').includes('..'))) {
    return { reason: 'unsafe-path' };
  }
  if (rest.length === 0) return { reason: 'empty-path' };
  return { path: rest.join('/') };
}

/**
 * Strips the first path component (whatever its name: `package/`, `node/`, …)
 * and normalises the rest. Returns null for absolute paths, paths containing a
 * `..` segment, and paths that are empty after stripping.
 */
export function normalizeEntryPath(raw: string): string | null {
  const verdict = classifyEntryPath(raw);
  return 'path' in verdict ? verdict.path : null;
}

/**
 * Walks the file entries npm would extract, yielding the installed path.
 * Links are reported through `onLink`; unsafe/empty paths through `onSkip`.
 */
function walkFiles(
  tgz: Buffer,
  options: TarOptions,
  onFile: (path: string, data: Buffer) => void,
  onSkip: (raw: string, reason: 'unsafe-path' | 'link' | 'empty-path') => void,
): void {
  const tar = gunzipTarball(tgz);
  const sawNpmignore = new Set<string>();
  walkTar(tar, ({ rawPath, type, data }) => {
    if (LINK_TYPES.has(type)) {
      onSkip(rawPath, 'link');
      return;
    }
    if (!FILE_TYPES.has(type)) return;
    let raw = rawPath;
    if (options.npmExtract) {
      const base = posix.basename(raw);
      if (base === '.npmignore') {
        sawNpmignore.add(raw);
      } else if (base === '.gitignore') {
        const renamed = raw.replace(/\.gitignore$/, '.npmignore');
        if (sawNpmignore.has(renamed)) return;
        raw = renamed;
      }
    }
    const verdict = classifyEntryPath(raw);
    if ('reason' in verdict) onSkip(raw, verdict.reason);
    else onFile(verdict.path, data);
  });
}

/** Fingerprints every regular file in the archive. Throws TarballError on corrupt input. */
export function indexTarball(tgz: Buffer, options: TarOptions = {}): TarballIndex {
  const files = new Map<string, FileFingerprint>();
  const skipped: TarballIndex['skipped'] = [];
  walkFiles(
    tgz,
    options,
    (path, data) => {
      files.set(path, { sha512: createHash('sha512').update(data).digest('hex'), size: data.length });
    },
    (path, reason) => {
      skipped.push({ path, reason });
    },
  );
  return { files, skipped };
}

/** Bytes of one package-relative file (last entry wins), or undefined. */
export function extractFile(tgz: Buffer, file: string, options: TarOptions = {}): Buffer | undefined {
  let found: Buffer | undefined;
  walkFiles(
    tgz,
    options,
    (path, data) => {
      if (path === file) found = data;
    },
    () => {},
  );
  // Copy, so the caller does not pin the whole inflated archive in memory.
  return found === undefined ? undefined : Buffer.from(found);
}
