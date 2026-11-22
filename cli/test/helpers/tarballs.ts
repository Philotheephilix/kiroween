import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { create, Parser } from 'tar';
import type { FileFingerprint } from '../../src/types.js';

/**
 * Test helpers shared by every engine test (and reusable by other suites):
 *  - writeTree / makeTempDir / removeDir: real file trees on disk;
 *  - buildTgz: a real npm-style .tgz built by node-tar (dev dependency only);
 *  - rawTar / paxRecords: hand-crafted tar bytes for header edge cases node-tar never writes;
 *  - nodeTarIndex: node-tar's own view of a tarball, as npm would strip it, for differential tests.
 */

/** Package-relative POSIX path → content. */
export type FileTree = Record<string, string | Buffer>;

export async function makeTempDir(prefix = 'depguard-test-'): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/** Writes every file of the tree under `dir`, creating folders as needed. */
export async function writeTree(dir: string, tree: FileTree): Promise<void> {
  for (const [file, content] of Object.entries(tree)) {
    const target = path.join(dir, ...file.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

export interface BuildTgzOptions {
  /** Top folder inside the archive (npm uses "package"; @types uses e.g. "node"). Default "package". */
  top?: string;
  /** Default true. */
  gzip?: boolean;
}

/** Packs the tree with node-tar (portable mode), like `npm pack` does. */
export async function buildTgz(tree: FileTree, options: BuildTgzOptions = {}): Promise<Buffer> {
  const top = options.top ?? 'package';
  const work = await makeTempDir('depguard-tgz-');
  try {
    await mkdir(path.join(work, top), { recursive: true });
    await writeTree(path.join(work, top), tree);
    const chunks: Buffer[] = [];
    for await (const chunk of create({ cwd: work, gzip: options.gzip ?? true, portable: true }, [top])) {
      chunks.push(Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  } finally {
    await removeDir(work);
  }
}

export function sha512Hex(data: Buffer | string): string {
  return createHash('sha512').update(data).digest('hex');
}

export function fingerprintsOf(tree: FileTree): Map<string, FileFingerprint> {
  const map = new Map<string, FileFingerprint>();
  for (const [file, content] of Object.entries(tree)) {
    const bytes = Buffer.from(content);
    map.set(file, { sha512: sha512Hex(bytes), size: bytes.length });
  }
  return map;
}

// ───────────────────────────── hand-crafted tar ─────────────────────────────

export interface RawTarEntry {
  /** Header name field (≤ 100 bytes). */
  name: string;
  /** Typeflag character; default '0'. Use '\0' for an old-style file. */
  type?: string;
  body?: Buffer | string;
  /** Size written in the header; defaults to the body length. */
  size?: number;
  /** Encode the size field in base-256. */
  base256Size?: boolean;
  linkname?: string;
  /** ustar prefix field (≤ 155 bytes). */
  prefix?: string;
  /** 'posix' writes "ustar\0" "00" (prefix honoured); 'gnu' writes "ustar  \0"; default 'posix'. */
  magic?: 'posix' | 'gnu';
  /** Corrupt the header checksum. */
  badChecksum?: boolean;
}

function putString(block: Buffer, offset: number, length: number, value: string): void {
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length > length) throw new Error(`"${value}" does not fit in ${length} bytes`);
  bytes.copy(block, offset);
}

function putOctal(block: Buffer, offset: number, length: number, value: number): void {
  putString(block, offset, length, `${value.toString(8).padStart(length - 1, '0')}\0`);
}

function header(entry: RawTarEntry, bodyLength: number): Buffer {
  const block = Buffer.alloc(512);
  putString(block, 0, 100, entry.name);
  putOctal(block, 100, 8, 0o644);
  putOctal(block, 108, 8, 0);
  putOctal(block, 116, 8, 0);
  const size = entry.size ?? bodyLength;
  if (entry.base256Size) {
    block[124] = 0x80;
    let rest = size;
    for (let i = 135; i > 124; i--) {
      block[i] = rest % 256;
      rest = Math.floor(rest / 256);
    }
  } else {
    putOctal(block, 124, 12, size);
  }
  putOctal(block, 136, 12, 0);
  const type = entry.type ?? '0';
  block[156] = type === '\0' ? 0 : type.charCodeAt(0);
  putString(block, 157, 100, entry.linkname ?? '');
  if ((entry.magic ?? 'posix') === 'posix') {
    putString(block, 257, 8, 'ustar\u000000');
  } else {
    putString(block, 257, 8, 'ustar  \0');
  }
  if (entry.prefix) putString(block, 345, 155, entry.prefix);
  block.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  if (entry.badChecksum) sum += 1;
  putString(block, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `);
  return block;
}

/** Builds raw (uncompressed) tar bytes from hand-specified headers, ending with two zero blocks. */
export function rawTar(entries: RawTarEntry[], options: { end?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.body ?? '');
    parts.push(header(entry, body.length));
    if (body.length > 0) {
      parts.push(body, Buffer.alloc((512 - (body.length % 512)) % 512));
    }
  }
  if (options.end ?? true) parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

/** pax extended-header body: "<len> key=value\n" records with correct self-inclusive lengths. */
export function paxRecords(records: Record<string, string>): Buffer {
  let text = '';
  for (const [key, value] of Object.entries(records)) {
    const payload = ` ${key}=${value}\n`;
    let length = Buffer.byteLength(payload) + 1;
    while (String(length).length + Buffer.byteLength(payload) !== length) {
      length = String(length).length + Buffer.byteLength(payload);
    }
    text += `${length}${payload}`;
  }
  return Buffer.from(text, 'utf8');
}

// ───────────────────────────── node-tar reference ─────────────────────────────

export interface ReferenceIndex {
  files: Map<string, FileFingerprint>;
  links: string[];
}

/**
 * node-tar's parse of a tarball, keyed the way npm installs it: first path
 * component stripped, empty and "." segments dropped, regular files only,
 * last entry wins. Used as the oracle in differential tests.
 */
export function nodeTarIndex(tgz: Buffer): Promise<ReferenceIndex> {
  return new Promise((resolve, reject) => {
    const files = new Map<string, FileFingerprint>();
    const links: string[] = [];
    const parser = new Parser({
      onReadEntry: (entry) => {
        if (/Link$/.test(entry.type)) {
          links.push(entry.path);
          entry.resume();
          return;
        }
        if (!/^(File|OldFile|ContiguousFile)$/.test(entry.type)) {
          entry.resume();
          return;
        }
        const key = entry.path
          .split('/')
          .slice(1)
          .filter((segment) => segment !== '' && segment !== '.')
          .join('/');
        const hash = createHash('sha512');
        let size = 0;
        entry.on('data', (chunk: Buffer) => {
          hash.update(chunk);
          size += chunk.length;
        });
        entry.on('end', () => {
          if (key !== '') files.set(key, { sha512: hash.digest('hex'), size });
        });
      },
    });
    parser.on('end', () => resolve({ files, links }));
    parser.on('error', reject);
    parser.end(tgz);
  });
}
