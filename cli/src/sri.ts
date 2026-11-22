import { createHash } from 'node:crypto';

/**
 * Subresource Integrity, the way npm (ssri) means it.
 *
 * An SRI string is one or more whitespace-separated `algo-base64[?opts]`
 * tokens. Unknown algorithms and malformed tokens are ignored, never guessed.
 */

export type Algorithm = 'sha512' | 'sha384' | 'sha256' | 'sha1';

export interface Hash {
  algorithm: Algorithm;
  digest: Buffer;
}

/** Strongest first. */
const STRENGTH: readonly Algorithm[] = ['sha512', 'sha384', 'sha256', 'sha1'];

const DIGEST_BYTES: Record<Algorithm, number> = { sha512: 64, sha384: 48, sha256: 32, sha1: 20 };

const TOKEN = /^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/]+={0,2})(\?[\x21-\x7e]*)?$/;

function isAlgorithm(value: string): value is Algorithm {
  return (STRENGTH as readonly string[]).includes(value);
}

/** Parses every well-formed token, in order. Junk is ignored. */
export function parseSri(sri: string): Hash[] {
  const hashes: Hash[] = [];
  for (const token of sri.trim().split(/\s+/)) {
    const match = TOKEN.exec(token);
    if (!match) continue;
    const algorithm = match[1] ?? '';
    const b64 = match[2] ?? '';
    if (!isAlgorithm(algorithm)) continue;
    const digest = Buffer.from(b64, 'base64');
    // Reject digests of the wrong length (truncated or padded junk).
    if (digest.length !== DIGEST_BYTES[algorithm]) continue;
    hashes.push({ algorithm, digest });
  }
  return hashes;
}

/** sha512 > sha384 > sha256 > sha1; undefined for an empty list. */
export function strongest(hashes: Hash[]): Algorithm | undefined {
  for (const algorithm of STRENGTH) {
    if (hashes.some((h) => h.algorithm === algorithm)) return algorithm;
  }
  return undefined;
}

function digestOf(data: Buffer, algorithm: Algorithm): Buffer {
  return createHash(algorithm).update(data).digest();
}

/** "sha512-<b64>" (or the given algorithm) of the bytes. */
export function sriOf(data: Buffer, algorithm: Algorithm = 'sha512'): string {
  return `${algorithm}-${digestOf(data, algorithm).toString('base64')}`;
}

/**
 * True iff the data matches any digest of the strongest algorithm present in
 * `sri`. An SRI string with no parseable hash never verifies anything.
 */
export function verifySri(data: Buffer, sri: string): boolean {
  const hashes = parseSri(sri);
  const algorithm = strongest(hashes);
  if (!algorithm) return false;
  const actual = digestOf(data, algorithm);
  return hashes.some((h) => h.algorithm === algorithm && h.digest.equals(actual));
}

/**
 * Compares two SRI strings on the strongest algorithm they share.
 * 'incomparable' means they share no algorithm (or one side parses to nothing).
 */
export function compareSri(a: string, b: string): 'match' | 'mismatch' | 'incomparable' {
  const ha = parseSri(a);
  const hb = parseSri(b);
  const shared = STRENGTH.find(
    (algorithm) => ha.some((h) => h.algorithm === algorithm) && hb.some((h) => h.algorithm === algorithm),
  );
  if (!shared) return 'incomparable';
  const da = ha.filter((h) => h.algorithm === shared);
  const db = hb.filter((h) => h.algorithm === shared);
  return da.some((x) => db.some((y) => x.digest.equals(y.digest))) ? 'match' : 'mismatch';
}

/** Lowercase hex sha512 of the bytes. */
export function sha512Hex(data: Buffer): string {
  return createHash('sha512').update(data).digest('hex');
}

/**
 * Converts a registry `dist.shasum` (hex sha1) to "sha1-<b64>". A value that
 * is not 40 hex digits yields a token parseSri() rejects, so it verifies nothing.
 */
export function shasumToSri(hexSha1: string): string {
  const hex = hexSha1.trim().toLowerCase();
  const digest = /^[0-9a-f]{40}$/.test(hex) ? Buffer.from(hex, 'hex') : Buffer.alloc(0);
  return `sha1-${digest.toString('base64')}`;
}
