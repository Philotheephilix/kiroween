import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { createGunzip, gunzipSync } from 'node:zlib';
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
 *  - meta headers over 1 MiB are ignored;
 *  - entry paths: drop the first component, then strip absolute roots and
 *    drive letters (node-tar's stripAbsolutePath), refuse `..` segments.
 * The archive is inflated once, and only when it starts with the gzip magic
 * (node-tar never inflates twice), within a hard size cap.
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

/** Default cap on a tarball's inflated size. The largest real npm tarballs inflate to a few hundred MB. */
export const MAX_INFLATED_BYTES = 1024 ** 3;
/** Default cap on one archive entry. The largest real single files (native binaries) are ~150 MB. */
export const MAX_ENTRY_BYTES = 512 * 1024 ** 2;

export interface InflateOptions {
  /** Refuse archives that inflate beyond this many bytes (default MAX_INFLATED_BYTES, 1 GiB). */
  maxInflatedBytes?: number;
  /**
   * The exact inflated size, when already known (an earlier inflation of the
   * same verified bytes). Default: the size the gzip trailer declares.
   */
  inflatedSize?: number;
}

export interface TarOptions extends InflateOptions {
  /** Refuse any entry larger than this many bytes (default MAX_ENTRY_BYTES, 512 MiB). */
  maxEntryBytes?: number;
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
/** node-tar's default maxDepth: deeper entry paths are not extracted. */
const MAX_DEPTH = 1024;
/** zlib output chunk size when the gzip trailer cannot be trusted. */
const FALLBACK_CHUNK = 8 * 1024 * 1024;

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

/** An archive inflated by `inflateTarball`: the readers below never inflate it again. */
export class InflatedTar {
  constructor(readonly bytes: Buffer) {}
}

function isGzip(bytes: Buffer): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function mib(bytes: number): string {
  return `${Math.round((bytes / 1024 / 1024) * 10) / 10} MiB`;
}

function tooLarge(cap: number, why: string): TarballError {
  return new TarballError(`the tarball ${why}, above the ${cap}-byte (${mib(cap)}) inflated-size limit; it was not read`);
}

function isBufferTooLarge(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ERR_BUFFER_TOO_LARGE';
}

/** Deflate's best case is about 1032 inflated bytes per input byte; anything claiming more is not one honest stream. */
const MAX_DEFLATE_RATIO = 1100;

/**
 * Inflates gzip bytes into one buffer of exactly `size` bytes, with zlib
 * stopping there. Returns undefined when the stream inflates to more.
 */
function inflateExactly(tgz: Buffer, size: number): Buffer | undefined {
  // zlib allocates chunkSize up front, so a trailer must not size the buffer beyond what deflate can produce
  // from these bytes (about 1032:1): a 200-byte archive declaring 1 GiB is a lie, inflated the counted way instead.
  if (size > tgz.length * MAX_DEFLATE_RATIO + 1024) return undefined;
  try {
    return gunzipSync(tgz, { chunkSize: Math.max(64 * 1024, size + 1), maxOutputLength: Math.max(1, size) });
  } catch (error) {
    if (isBufferTooLarge(error)) return undefined;
    throw new TarballError(`not a valid gzip stream: ${(error as Error).message}`);
  }
}

/** The gzip size checks shared by both inflaters; undefined for input that is not gzip. */
function declaredSize(tgz: Buffer, options: InflateOptions): { cap: number; declared?: number } {
  const cap = options.maxInflatedBytes ?? MAX_INFLATED_BYTES;
  if (!isGzip(tgz)) {
    if (tgz.length > cap) throw tooLarge(cap, `is ${tgz.length} bytes of uncompressed tar`);
    return { cap };
  }
  // Every member ends with its inflated size (mod 2^32). The last member alone
  // inflates to at least that much, so a declared size above the cap is final.
  const declared = options.inflatedSize ?? (tgz.length >= 18 ? tgz.readUInt32LE(tgz.length - 4) : 0);
  if (declared > cap) throw tooLarge(cap, `declares ${declared} inflated bytes in its gzip trailer`);
  return { cap, declared };
}

/**
 * Returns the raw tar bytes: gzip input is inflated exactly once (whatever it
 * inflates to), anything else is returned as is. Throws TarballError on bad
 * gzip and when the archive is, or inflates to, more than `maxInflatedBytes`.
 *
 * Memory: npm writes a single gzip member, whose trailer declares the exact
 * inflated size, so the archive is inflated into one buffer of that size.
 * A stream that inflates past its trailer (several members, trailing data)
 * is read in chunks up to the cap and joined, which may briefly hold twice
 * the output; `inflateTarball` avoids that by counting first.
 */
export function gunzipTarball(tgz: Buffer, options: InflateOptions = {}): Buffer {
  const { cap, declared } = declaredSize(tgz, options);
  if (declared === undefined) return tgz;
  const exact = inflateExactly(tgz, declared);
  if (exact) return exact;
  try {
    return gunzipSync(tgz, { chunkSize: FALLBACK_CHUNK, maxOutputLength: cap });
  } catch (error) {
    if (isBufferTooLarge(error)) throw tooLarge(cap, `inflates to more than ${cap} bytes`);
    throw new TarballError(`not a valid gzip stream: ${(error as Error).message}`);
  }
}

/** Streams the gzip bytes through zlib, keeping only a count: the inflated size, refused past `cap`. */
function countInflated(tgz: Buffer, cap: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const gunzip = createGunzip({ chunkSize: 1024 * 1024 });
    let total = 0;
    gunzip.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > cap) {
        gunzip.destroy();
        reject(tooLarge(cap, `inflates to more than ${cap} bytes`));
      }
    });
    gunzip.on('end', () => resolve(total));
    gunzip.on('error', (error) => reject(new TarballError(`not a valid gzip stream: ${error.message}`)));
    gunzip.end(tgz);
  });
}

/**
 * Inflates once, into one buffer of the exact inflated size: the size the gzip
 * trailer declares, or, for a stream that inflates past it, the size counted
 * by a streaming pass that holds nothing. Peak memory stays near one copy of
 * the archive, and never more than `maxInflatedBytes` is inflated.
 * Pass the result to indexTarball / extractFile, which never inflate it again.
 */
export async function inflateTarball(tgz: Buffer, options: InflateOptions = {}): Promise<InflatedTar> {
  const { cap, declared } = declaredSize(tgz, options);
  if (declared === undefined) return new InflatedTar(tgz);
  const exact = inflateExactly(tgz, declared) ?? inflateExactly(tgz, await countInflated(tgz, cap));
  if (!exact) throw new TarballError('the gzip stream inflated differently twice');
  return new InflatedTar(exact);
}

/** Synchronous `inflateTarball` for bytes inflated before (`inflatedSize` known) or small archives. */
export function inflateTarballSync(tgz: Buffer, options: InflateOptions = {}): InflatedTar {
  return new InflatedTar(gunzipTarball(tgz, options));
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
function walkTar(tar: Buffer, maxEntryBytes: number, visit: (entry: Entry) => void): void {
  // gzip(gzip(tar)): node-tar inflates once and then finds no tar header; never inflate again.
  if (isGzip(tar)) {
    throw new TarballError('the inflated archive is itself gzip data; npm inflates a tarball once, so this is not a tar archive npm can extract');
  }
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

    if (size > maxEntryBytes) {
      throw new TarballError(`tar entry at byte ${headerAt} declares ${size} bytes, above the ${maxEntryBytes}-byte (${mib(maxEntryBytes)}) per-entry limit`);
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

const isSeparator = (code: number): boolean => code === 0x2f || code === 0x5c;

/**
 * `path.win32.parse(path).root`, computed from the leading components only, so
 * stripping a long run of roots stays linear (parse() also scans for the base
 * name and extension on every call).
 */
function win32Root(path: string): string {
  const length = path.length;
  if (length === 0) return '';
  const first = path.charCodeAt(0);
  if (length === 1) return isSeparator(first) ? path : '';
  if (isSeparator(first)) {
    let rootEnd = 1;
    if (isSeparator(path.charCodeAt(1))) {
      // UNC root: two separators, a server, separators, a share.
      let j = 2;
      let last = j;
      while (j < length && !isSeparator(path.charCodeAt(j))) j++;
      if (j < length && j !== last) {
        last = j;
        while (j < length && isSeparator(path.charCodeAt(j))) j++;
        if (j < length && j !== last) {
          last = j;
          while (j < length && !isSeparator(path.charCodeAt(j))) j++;
          if (j === length) rootEnd = j;
          else if (j !== last) rootEnd = j + 1;
        }
      }
    }
    return path.slice(0, rootEnd);
  }
  const letter = (first | 0x20) >= 0x61 && (first | 0x20) <= 0x7a;
  if (letter && path.charCodeAt(1) === 0x3a) {
    if (length === 2) return path;
    return isSeparator(path.charCodeAt(2)) ? path.slice(0, 3) : path.slice(0, 2);
  }
  return '';
}

/**
 * node-tar's stripAbsolutePath: strips roots by win32 rules on every platform
 * (`/`, `\`, `C:`, `C:\`, `//server/share/`), a leading `/` one at a time.
 */
function stripAbsolutePath(path: string): string {
  for (;;) {
    const root = path.charAt(0) === '/' && path.slice(0, 4) !== '//?/' ? '/' : win32Root(path);
    if (root === '') return path; // neither absolute nor rooted (a win32-absolute path always has a root)
    path = path.slice(root.length);
  }
}

/** node-tar Unpack with `strip: 1` (pacote), on a POSIX file system. */
function classifyEntryPath(raw: string): PathVerdict {
  if (raw.includes('\0')) return { reason: 'unsafe-path' };
  // 1. Drop the first component, whatever it is ("package", "", "C:", …).
  const parts = raw.split('/');
  if (parts.length - 1 > MAX_DEPTH) return { reason: 'unsafe-path' };
  // 2. Strip absolute roots and drive letters from what remains.
  const stripped = stripAbsolutePath(parts.slice(1).join('/'));
  // 3. A '..' segment, with either separator, is never extracted.
  if (stripped.replaceAll('\\', '/').split('/').includes('..')) return { reason: 'unsafe-path' };
  // 4. The file lands at path.resolve(cwd, stripped): '' and '.' segments vanish.
  const rest = stripped.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (rest.length === 0) return { reason: 'empty-path' };
  return { path: rest.join('/') };
}

/**
 * Strips the first path component (whatever its name: `package/`, `node/`, …),
 * then any absolute root or drive letter, and normalises the rest, exactly as
 * npm extracts it. Returns null for paths with a `..` segment, paths deeper
 * than node-tar's 1024 segments, and paths that are empty after stripping.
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
  input: Buffer | InflatedTar,
  options: TarOptions,
  onFile: (path: string, data: Buffer) => void,
  onSkip: (raw: string, reason: 'unsafe-path' | 'link' | 'empty-path') => void,
): void {
  const tar = input instanceof InflatedTar ? input.bytes : gunzipTarball(input, options);
  const sawNpmignore = new Set<string>();
  walkTar(tar, options.maxEntryBytes ?? MAX_ENTRY_BYTES, ({ rawPath, type, data }) => {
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

/**
 * Fingerprints every regular file in the archive (raw bytes are inflated once;
 * an InflatedTar never again). Throws TarballError on corrupt or oversized input.
 */
export function indexTarball(tgz: Buffer | InflatedTar, options: TarOptions = {}): TarballIndex {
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
export function extractFile(tgz: Buffer | InflatedTar, file: string, options: TarOptions = {}): Buffer | undefined {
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
