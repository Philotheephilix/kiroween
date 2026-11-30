import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CATALOGUE, FINDING_CODES, severityOf } from '../../src/catalogue.js';
import { CREW } from '../../src/crew/index.js';
import { CONSULTS, ORGANS } from '../../src/types.js';

/** The crew's sources, and the consultants' (seal, advisories). */
const sources = ['../../src/crew/', '../../src/consult/'].flatMap((dir) => {
  const url = new URL(dir, import.meta.url);
  return readdirSync(url)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ file: f, text: readFileSync(new URL(f, url), 'utf8') }));
});

/** Every code passed to finding(organ, 'CODE', …) in the crew sources. */
function emittedCodes(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { file, text } of sources) {
    for (const m of text.matchAll(/\bfinding\(\s*[\w'-]+\s*,\s*'([A-Z0-9_]+)'/g)) {
      const code = m[1] as string;
      out.set(code, [...(out.get(code) ?? []), file]);
    }
  }
  return out;
}

/** The normative table in the design doc. */
function designTable(): Map<string, { organ: string; severity: string }> {
  const design = readFileSync(new URL('../../../.kiro/specs/autopsy-crew/design.md', import.meta.url), 'utf8');
  const rows = new Map<string, { organ: string; severity: string }>();
  for (const m of design.matchAll(/^\| `([A-Z0-9_]+)` \| ([\w-]+) \| (\w+) \|/gm)) rows.set(m[1] as string, { organ: m[2] as string, severity: m[3] as string });
  return rows;
}

describe('finding catalogue', () => {
  it('every code an organ emits is in the catalogue', () => {
    const emitted = emittedCodes();
    expect(emitted.size).toBeGreaterThan(30);
    for (const [code, files] of emitted) expect(CATALOGUE[code], `${code} (emitted in ${files.join(', ')})`).toBeDefined();
  });

  it('every catalogue code is emitted somewhere (no dead entries)', () => {
    const emitted = emittedCodes();
    for (const code of FINDING_CODES) expect(emitted.has(code), code).toBe(true);
  });

  it('codes are emitted only by their own organ', () => {
    for (const [code, files] of emittedCodes()) {
      const organ = CATALOGUE[code]?.organ;
      if (organ === 'any') continue;
      for (const file of files) expect(file, code).toBe(`${organ}.ts`);
    }
  });

  it('matches the normative table in .kiro/specs/autopsy-crew/design.md exactly', () => {
    const table = designTable();
    expect([...table.keys()].sort()).toEqual([...FINDING_CODES]);
    for (const [code, row] of table) {
      expect(CATALOGUE[code]?.organ, code).toBe(row.organ);
      expect(CATALOGUE[code]?.severity, code).toBe(row.severity);
    }
  });

  it('every entry explains itself and says what to do', () => {
    for (const code of FINDING_CODES) {
      const entry = CATALOGUE[code];
      expect(entry?.meaning.length, code).toBeGreaterThan(20);
      expect(entry?.remedy.length, code).toBeGreaterThan(10);
      expect(entry?.organ === 'any' || ORGANS.includes(entry?.organ as never) || CONSULTS.includes(entry?.organ as never), code).toBe(true);
      expect(severityOf(code)).toBe(entry?.severity);
    }
  });
});

describe('CREW', () => {
  it('holds the four organs in the fixed order of ORGANS', () => {
    expect(CREW.map((e) => e.organ)).toEqual([...ORGANS]);
    expect(CREW.map((e) => e.title)).toEqual(['Byte-diff', 'Script-sniffer', 'Provenance', 'Graph-drift']);
    expect(Object.isFrozen(CREW)).toBe(true);
  });
});
