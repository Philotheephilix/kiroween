import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compareSri, parseSri, sha512Hex, shasumToSri, sriOf, strongest, verifySri } from '../src/sri.js';

const b64 = (algorithm: string, data: string): string => createHash(algorithm).update(data).digest('base64');

describe('parseSri', () => {
  it('parses whitespace-separated tokens in order, with options', () => {
    const sri = `sha1-${b64('sha1', 'x')}  sha512-${b64('sha512', 'x')}?foo=bar\n sha256-${b64('sha256', 'x')}`;
    expect(parseSri(sri).map((h) => h.algorithm)).toEqual(['sha1', 'sha512', 'sha256']);
    expect(parseSri(sri)[1]?.digest.equals(createHash('sha512').update('x').digest())).toBe(true);
  });

  it('ignores unknown algorithms, malformed base64 and wrong digest lengths', () => {
    const good = `sha384-${b64('sha384', 'x')}`;
    const sri = [
      'md5-1B2M2Y8AsgTpgAmY7PhCfg==',
      'sha512-not*base64',
      'sha512-',
      `sha512-${b64('sha256', 'x')}`, // a 32-byte digest under sha512
      'garbage',
      `SHA512-${b64('sha512', 'x')}`, // algorithm names are lowercase
      good,
    ].join(' ');
    expect(parseSri(sri)).toHaveLength(1);
    expect(parseSri(sri)[0]?.algorithm).toBe('sha384');
    expect(parseSri('')).toEqual([]);
  });
});

describe('strongest', () => {
  it('ranks sha512 > sha384 > sha256 > sha1', () => {
    const hashes = parseSri(`sha1-${b64('sha1', 'a')} sha256-${b64('sha256', 'a')} sha384-${b64('sha384', 'a')}`);
    expect(strongest(hashes)).toBe('sha384');
    expect(strongest(parseSri(`sha1-${b64('sha1', 'a')} sha512-${b64('sha512', 'a')}`))).toBe('sha512');
    expect(strongest([])).toBeUndefined();
  });
});

describe('sriOf / sha512Hex / shasumToSri', () => {
  it('matches known vectors for the empty string', () => {
    expect(sriOf(Buffer.alloc(0))).toBe(
      'sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg==',
    );
    expect(sriOf(Buffer.alloc(0), 'sha1')).toBe('sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=');
    expect(sha512Hex(Buffer.alloc(0))).toBe(
      'cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e',
    );
    expect(shasumToSri('DA39A3EE5E6B4B0D3255BFEF95601890AFD80709')).toBe('sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=');
  });

  it('turns an invalid shasum into a token that verifies nothing', () => {
    const sri = shasumToSri('not-hex');
    expect(parseSri(sri)).toEqual([]);
    expect(verifySri(Buffer.from('x'), sri)).toBe(false);
  });
});

describe('verifySri', () => {
  const data = Buffer.from('the true body');

  it('accepts matching data and rejects other data', () => {
    expect(verifySri(data, sriOf(data))).toBe(true);
    expect(verifySri(Buffer.from('a stitched body'), sriOf(data))).toBe(false);
  });

  it('uses only the strongest algorithm present', () => {
    // A correct sha1 cannot rescue a wrong sha512 (sha1 collisions are practical).
    const wrongStrong = `sha512-${b64('sha512', 'other')} ${sriOf(data, 'sha1')}`;
    expect(verifySri(data, wrongStrong)).toBe(false);
    // Any digest of the strongest algorithm may match.
    const twoStrong = `sha512-${b64('sha512', 'other')} ${sriOf(data)}`;
    expect(verifySri(data, twoStrong)).toBe(true);
  });

  it('never verifies against an SRI with no usable hash', () => {
    expect(verifySri(data, '')).toBe(false);
    expect(verifySri(data, 'md5-abc')).toBe(false);
  });
});

describe('compareSri', () => {
  const x = Buffer.from('x');
  const y = Buffer.from('y');

  it('compares on the strongest shared algorithm', () => {
    expect(compareSri(sriOf(x), sriOf(x))).toBe('match');
    expect(compareSri(sriOf(x), sriOf(y))).toBe('mismatch');
    // Shared sha1 differs even though only one side has sha512.
    expect(compareSri(`${sriOf(x)} ${sriOf(x, 'sha1')}`, sriOf(y, 'sha1'))).toBe('mismatch');
    expect(compareSri(`${sriOf(x)} ${sriOf(y, 'sha1')}`, `${sriOf(x)} ${sriOf(x, 'sha1')}`)).toBe('match');
  });

  it('reports "no common algorithm" distinctly from mismatch', () => {
    expect(compareSri(sriOf(x), sriOf(x, 'sha1'))).toBe('incomparable');
    expect(compareSri('', sriOf(x))).toBe('incomparable');
    expect(compareSri('junk', 'junk')).toBe('incomparable');
  });
});
