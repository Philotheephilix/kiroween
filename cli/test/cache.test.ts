import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cachePathFor, defaultCacheDir, readFromCache } from '../src/cache.js';
import { parseSri, sriOf } from '../src/sri.js';
import { makeTempDir, removeDir } from './helpers/tarballs.js';

describe('defaultCacheDir', () => {
  it('prefers npm_config_cache (either case)', () => {
    expect(defaultCacheDir({ npm_config_cache: '/c' }, 'linux', '/home/u')).toBe('/c');
    expect(defaultCacheDir({ NPM_CONFIG_CACHE: '/C' }, 'linux', '/home/u')).toBe('/C');
    expect(defaultCacheDir({ npm_config_cache: '' }, 'linux', '/home/u')).toBe('/home/u/.npm');
  });

  it('uses ~/.npm on POSIX and %LOCALAPPDATA%\\npm-cache on Windows', () => {
    expect(defaultCacheDir({}, 'darwin', '/Users/u')).toBe('/Users/u/.npm');
    expect(defaultCacheDir({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u')).toBe(
      'C:\\Users\\u\\AppData\\Local\\npm-cache',
    );
    expect(defaultCacheDir({}, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\npm-cache');
  });
});

describe('cachePathFor', () => {
  it('follows the cacache content-v2 layout', () => {
    const [hash] = parseSri(sriOf(Buffer.from('x')));
    if (!hash) throw new Error('unreachable');
    const hex = hash.digest.toString('hex');
    expect(cachePathFor('/root/.npm', hash)).toBe(
      path.join('/root/.npm', '_cacache', 'content-v2', 'sha512', hex.slice(0, 2), hex.slice(2, 4), hex.slice(4)),
    );
  });
});

describe('readFromCache', () => {
  let cacheDir: string;
  beforeEach(async () => {
    cacheDir = await makeTempDir();
  });
  afterEach(async () => {
    await removeDir(cacheDir);
  });

  async function store(sri: string, data: Buffer, which = 0): Promise<void> {
    const hash = parseSri(sri)[which];
    if (!hash) throw new Error('no hash');
    const file = cachePathFor(cacheDir, hash);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  it('returns verified bytes on a hit', async () => {
    const data = Buffer.from('tarball bytes');
    await store(sriOf(data), data);
    const result = readFromCache(cacheDir, sriOf(data));
    expect(result.poisoned).toBe(false);
    expect(result.data?.equals(data)).toBe(true);
  });

  it('never reads a content file larger than the tarball cap into memory (DG-SEC-08)', async () => {
    const data = Buffer.alloc(4096, 7);
    await store(sriOf(data), data);
    expect(readFromCache(cacheDir, sriOf(data), 4095)).toEqual({ poisoned: false });
    expect(readFromCache(cacheDir, sriOf(data), 4096).data?.equals(data)).toBe(true);
  });

  it('misses cleanly when nothing is stored', () => {
    expect(readFromCache(cacheDir, sriOf(Buffer.from('absent')))).toEqual({ poisoned: false });
    expect(readFromCache(path.join(cacheDir, 'does-not-exist'), sriOf(Buffer.from('x')))).toEqual({ poisoned: false });
  });

  it('flags a content file that fails verification as poisoned and ignores it', async () => {
    const data = Buffer.from('genuine');
    await store(sriOf(data), Buffer.from('stitched'));
    expect(readFromCache(cacheDir, sriOf(data))).toEqual({ poisoned: true });
  });

  it('tries every hash, strongest first, and verifies against the strongest algorithm', async () => {
    const data = Buffer.from('genuine');
    const sri = `${sriOf(data, 'sha1')} ${sriOf(data)}`;
    // Only the sha1-addressed content exists, and it is genuine.
    await store(sri, data, 0);
    expect(readFromCache(cacheDir, sri).data?.equals(data)).toBe(true);
  });

  it('rejects sha1-addressed content that does not match the sha512 in the same SRI', async () => {
    const data = Buffer.from('genuine');
    const sri = `${sriOf(data, 'sha1')} ${sriOf(data)}`;
    await store(sri, Buffer.from('collision'), 0);
    expect(readFromCache(cacheDir, sri)).toEqual({ poisoned: true });
  });

  it('reports poisoning even when another entry verifies', async () => {
    const data = Buffer.from('genuine');
    const sri = `${sriOf(data, 'sha1')} ${sriOf(data)}`;
    await store(sri, Buffer.from('bad'), 1);
    await store(sri, data, 0);
    const result = readFromCache(cacheDir, sri);
    expect(result.poisoned).toBe(true);
    expect(result.data?.equals(data)).toBe(true);
  });

  it('finds a real tarball from this project in the npm cache', () => {
    const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
      packages: Record<string, { integrity?: string }>;
    };
    const npmCache = defaultCacheDir();
    const hit = Object.values(lock.packages).find(
      (entry) => entry.integrity && parseSri(entry.integrity).some((h) => existsSync(cachePathFor(npmCache, h))),
    );
    if (!hit?.integrity) return; // cold cache: nothing to check here
    const result = readFromCache(npmCache, hit.integrity);
    expect(result.poisoned).toBe(false);
    expect(result.data).toBeDefined();
  });
});
