import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { readInstalled } from '../../src/disk.js';
import { nameFromPath } from '../../src/lockfile.js';
import { compareSri, parseSri, sha512Hex, sriOf, verifySri } from '../../src/sri.js';
import type { Algorithm } from '../../src/sri.js';
import { extractFile, indexTarball, normalizeEntryPath } from '../../src/tarball.js';
import { buildTgz, makeTempDir, removeDir, writeTree } from '../helpers/tarballs.js';
import type { FileTree } from '../helpers/tarballs.js';

// ───────────────────────────── arbitraries ─────────────────────────────

const algorithm = fc.constantFrom<Algorithm>('sha512', 'sha384', 'sha256', 'sha1');
const bytes = fc.uint8Array({ maxLength: 512 }).map((a) => Buffer.from(a));

/** SRI-ish strings: well-formed tokens, junk, and mixtures of both. */
const sriString = fc.oneof(
  fc.tuple(fc.array(fc.tuple(bytes, algorithm), { minLength: 1, maxLength: 3 })).map(([parts]) => parts.map(([b, a]) => sriOf(b, a)).join(' ')),
  fc.string(),
  fc.tuple(bytes, algorithm, fc.string()).map(([b, a, junk]) => `${junk} ${sriOf(b, a)}?opt`),
  fc.constantFrom('', 'sha512-', 'md5-abc', 'sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk='),
);

const SEGMENT_CHARS = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~ é日'];
const segment = fc
  .string({ unit: fc.constantFrom(...SEGMENT_CHARS), minLength: 1, maxLength: 40 })
  .filter((s) => s !== '.' && s !== '..' && s.trim() === s);
const safePath = fc
  .array(segment, { minLength: 1, maxLength: 6 })
  .map((segments) => segments.join('/'))
  .filter((p) => p.length <= 150);

/** No path may be a folder of another (case-insensitively, to stay valid on any file system). */
function isValidTree(paths: string[]): boolean {
  const lower = paths.map((p) => p.toLowerCase());
  return lower.every((p) => lower.every((q) => p === q || !q.startsWith(`${p}/`)));
}

const fileTree = (minContent = 0) =>
  fc
    .uniqueArray(safePath, { minLength: 1, maxLength: 8, selector: (p) => p.toLowerCase() })
    .filter(isValidTree)
    .chain((paths) =>
      fc.tuple(...paths.map(() => fc.uint8Array({ minLength: minContent, maxLength: 3000 }))).map((contents) => {
        const tree: FileTree = {};
        paths.forEach((p, i) => {
          tree[p] = Buffer.from(contents[i] ?? []);
        });
        return tree;
      }),
    );

const topFolder = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/);

const packageName = fc.oneof(
  fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,20}$/).filter((n) => n !== 'node_modules' && n !== 'favicon.ico'),
  fc
    .tuple(fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,12}$/), fc.oneof(fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,12}$/), fc.constant('node_modules')))
    .map(([scope, name]) => `@${scope}/${name}`),
);

/**
 * Reference model: node-tar 7's Unpack[CHECKPATH] and stripAbsolutePath,
 * transcribed, as pacote runs them on POSIX (strip: 1, default maxDepth 1024).
 * Returns the path the file is written to, relative to the package folder, or
 * null when node-tar does not extract the entry.
 */
function nodeTarExtractPath(raw: string): string | null {
  const parts = raw.split('/');
  parts.splice(0, 1);
  if (parts.length > 1024) return null;
  let p = parts.join('/');
  let parsed = path.win32.parse(p);
  while (path.win32.isAbsolute(p) || parsed.root) {
    const root = p.charAt(0) === '/' && p.slice(0, 4) !== '//?/' ? '/' : parsed.root;
    p = p.slice(root.length);
    parsed = path.win32.parse(p);
  }
  if (p.replaceAll('\\', '/').split('/').includes('..')) return null;
  const absolute = path.posix.resolve('/cwd', p);
  return absolute === '/cwd' ? null : absolute.slice('/cwd/'.length);
}

const pathToken = fc.constantFrom('/', '//', '\\', '\\\\', 'C:', 'c:', 'z:', '?', '//?/', '\\\\?\\', '.', '..', ':', 'a', 'package', 'srv', ' ');
const entryPath = fc.oneof(
  fc.array(pathToken, { maxLength: 16 }).map((t) => t.join('')),
  fc.string({ unit: fc.constantFrom('/', '\\', ':', '.', '?', 'C', 'a'), maxLength: 24 }),
  fc.string(),
);

// ───────────────────────────── properties ─────────────────────────────

describe('reanimation-engine properties', () => {
  // Feature: reanimation-engine, Property 1: SRI round-trip
  // Validates: Requirements 2.1, 2.2
  it('Property 1: SRI round-trip', () => {
    fc.assert(
      fc.property(bytes, algorithm, (b, a) => {
        expect(verifySri(b, sriOf(b, a))).toBe(true);
      }),
    );
  });

  // Feature: reanimation-engine, Property 2: SRI tamper detection
  // Validates: Requirements 2.2
  it('Property 2: SRI tamper detection', () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 1, maxLength: 512 }),
        fc.nat(),
        fc.integer({ min: 0, max: 7 }),
        (array, position, bit) => {
          const original = Buffer.from(array);
          const flipped = Buffer.from(original);
          const at = position % flipped.length;
          flipped[at] = (flipped[at] ?? 0) ^ (1 << bit);
          expect(verifySri(flipped, sriOf(original))).toBe(false);
        },
      ),
    );
  });

  // Feature: reanimation-engine, Property 3: SRI comparison symmetry
  // Validates: Requirements 2.3
  it('Property 3: SRI comparison symmetry', () => {
    fc.assert(
      fc.property(sriString, sriString, (x, y) => {
        expect(compareSri(x, y)).toBe(compareSri(y, x));
        if (parseSri(x).length >= 1) expect(compareSri(x, x)).toBe('match');
      }),
    );
  });

  // Feature: reanimation-engine, Property 4: Tarball index faithfulness
  // Validates: Requirements 4.1, 4.2, 4.4, 4.5
  it('Property 4: Tarball index faithfulness', async () => {
    await fc.assert(
      fc.asyncProperty(fileTree(), topFolder, fc.boolean(), async (tree, top, gzip) => {
        const tgz = await buildTgz(tree, { top, gzip });
        const index = indexTarball(tgz);
        expect([...index.files.keys()].sort()).toEqual(Object.keys(tree).sort());
        for (const [file, content] of Object.entries(tree)) {
          expect(index.files.get(file)).toEqual({ sha512: sha512Hex(Buffer.from(content)), size: content.length });
        }
        expect(index.skipped).toEqual([]);
      }),
      { numRuns: 50 },
    );
  });

  // Feature: reanimation-engine, Property 5: Path safety
  // Validates: Requirements 4.3
  it('Property 5: Path safety', () => {
    const token = fc.constantFrom('..', '.', '/', '//', '\\', '..\\', 'a', 'package', '', 'C:', '\0', ' ', 'é');
    const rawPath = fc.oneof(fc.string(), fc.array(token, { maxLength: 12 }).map((t) => t.join('')), fc.string({ unit: 'binary' }));
    fc.assert(
      fc.property(rawPath, (raw) => {
        const normalized = normalizeEntryPath(raw);
        if (normalized === null) return;
        expect(normalized.startsWith('/')).toBe(false);
        const segments = normalized.split('/');
        expect(segments.every((s) => s !== '' && s !== '.' && s !== '..')).toBe(true);
        expect(normalized.includes('\0')).toBe(false);
      }),
      { numRuns: 2000 },
    );
  });

  // Feature: reanimation-engine, Property 9: Entry paths as node-tar extracts them
  // Validates: Requirements 4.2, 4.3
  it('Property 9: Entry paths as node-tar extracts them', () => {
    fc.assert(
      fc.property(entryPath, (raw) => {
        fc.pre(!raw.includes('\0'));
        expect(normalizeEntryPath(raw)).toBe(nodeTarExtractPath(raw));
      }),
      { numRuns: 5000 },
    );
  });

  // Feature: reanimation-engine, Property 6: Extraction agrees with the index
  // Validates: Requirements 4.4, 5.4
  it('Property 6: Extraction agrees with the index', async () => {
    await fc.assert(
      fc.asyncProperty(fileTree(), topFolder, async (tree, top) => {
        const tgz = await buildTgz(tree, { top });
        const index = indexTarball(tgz);
        for (const [file, fingerprint] of index.files) {
          const extracted = extractFile(tgz, file);
          expect(extracted && sha512Hex(extracted)).toBe(fingerprint.sha512);
        }
      }),
      { numRuns: 30 },
    );
  });

  // Feature: reanimation-engine, Property 7: Disk fingerprint determinism
  // Validates: Requirements 5.1
  it('Property 7: Disk fingerprint determinism', async () => {
    await fc.assert(
      fc.asyncProperty(fileTree(1), fc.nat(), fc.nat(), fc.integer({ min: 1, max: 255 }), async (tree, pick, position, delta) => {
        const dir = await makeTempDir('depguard-prop7-');
        try {
          await writeTree(dir, tree);
          const first = await readInstalled(dir);
          const second = await readInstalled(dir);
          expect([...(second?.files ?? [])]).toEqual([...(first?.files ?? [])]);

          const files = Object.keys(tree);
          const victim = files[pick % files.length] ?? '';
          const content = Buffer.from(tree[victim] ?? '');
          const at = position % content.length;
          content[at] = ((content[at] ?? 0) + delta) % 256;
          await writeFile(path.join(dir, ...victim.split('/')), content);

          const third = await readInstalled(dir);
          for (const file of files) {
            const changed = third?.files.get(file)?.sha512 !== first?.files.get(file)?.sha512;
            expect(changed, file).toBe(file === victim);
          }
        } finally {
          await removeDir(dir);
        }
      }),
      { numRuns: 40 },
    );
  });

  // Feature: reanimation-engine, Property 8: Ledger name derivation
  // Validates: Requirements 1.3
  it('Property 8: Ledger name derivation', () => {
    fc.assert(
      fc.property(fc.array(packageName, { minLength: 1, maxLength: 6 }), (chain) => {
        const lockPath = chain.map((n) => `node_modules/${n}`).join('/');
        expect(nameFromPath(lockPath)).toBe(chain[chain.length - 1]);
      }),
      { numRuns: 1000 },
    );
  });
});
