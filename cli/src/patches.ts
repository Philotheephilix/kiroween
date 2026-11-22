import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parsePatch } from 'diff';
import type { StructuredPatch } from 'diff';
import type { PackagePatch } from './types.js';

/**
 * patch-package support: `<root>/patches/*.patch` files are parsed and each
 * file diff is attributed to the innermost installed package its header names
 * (`a/node_modules/<pkg>/…`, `a/node_modules/a/node_modules/@s/b/…`).
 */

export type LoadedPatches = PackagePatch[] & { forPatient(id: string): PackagePatch[] };

interface Targeted {
  /** Install path of the patched package, e.g. "node_modules/a/node_modules/@s/b". */
  id: string;
  patch: PackagePatch;
}

const DEV_NULL = '/dev/null';

/** Strips git's a/ or b/ prefix. */
function stripSidePrefix(name: string): string {
  return /^[ab]\//.test(name) ? name.slice(2) : name;
}

/**
 * Splits "node_modules/a/node_modules/@s/b/lib/x.js" into the innermost
 * package id ("node_modules/a/node_modules/@s/b") and its file ("lib/x.js").
 */
export function splitPatchTarget(target: string): { id: string; file: string } | undefined {
  const segments = target.split('/').filter((segment) => segment !== '' && segment !== '.');
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i] !== 'node_modules') continue;
    const nameLength = segments[i + 1]?.startsWith('@') ? 2 : 1;
    const fileStart = i + 1 + nameLength;
    if (fileStart >= segments.length) continue;
    const file = segments.slice(fileStart);
    if (file.includes('..')) return undefined;
    return { id: segments.slice(0, fileStart).join('/'), file: file.join('/') };
  }
  return undefined;
}

function targetOf(name: string | undefined): { id: string; file: string } | undefined {
  return name && name !== DEV_NULL ? splitPatchTarget(stripSidePrefix(name)) : undefined;
}

function attribute(patchFile: string, parsed: StructuredPatch): Targeted[] {
  const creates = parsed.oldFileName === DEV_NULL || parsed.isCreate === true;
  const deletes = parsed.newFileName === DEV_NULL || parsed.isDelete === true;
  const oldTarget = targetOf(parsed.oldFileName);
  const newTarget = targetOf(parsed.newFileName);

  if (parsed.isRename === true && oldTarget && newTarget && oldTarget.file !== newTarget.file) {
    // A rename deletes the old file. The new file's hunks apply to the OLD
    // file's content (patch.oldFileName names it), so it is not a creation.
    return [
      {
        id: oldTarget.id,
        patch: { patchFile, file: oldTarget.file, patch: { ...parsed, hunks: [] }, creates: false, deletes: true },
      },
      { id: newTarget.id, patch: { patchFile, file: newTarget.file, patch: parsed, creates: false, deletes: false } },
    ];
  }
  const target = creates ? (newTarget ?? oldTarget) : (oldTarget ?? newTarget);
  if (!target) return [];
  return [{ id: target.id, patch: { patchFile, file: target.file, patch: parsed, creates, deletes } }];
}

function listPatchFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.patch'))
      .map((entry) => path.join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Loads every `<root>/patches/*.patch`, in file-name order. Unreadable or
 * unparseable patch files, and diffs that do not target a file inside a
 * node_modules package, are skipped.
 */
export function loadPatches(root: string): LoadedPatches {
  const targeted: Targeted[] = [];
  for (const patchFile of listPatchFiles(path.join(path.resolve(root), 'patches'))) {
    let parsed: StructuredPatch[];
    try {
      parsed = parsePatch(readFileSync(patchFile, 'utf8'));
    } catch {
      continue;
    }
    for (const diff of parsed) targeted.push(...attribute(patchFile, diff));
  }

  const byPatient = new Map<string, PackagePatch[]>();
  for (const { id, patch } of targeted) {
    const list = byPatient.get(id) ?? [];
    list.push(patch);
    byPatient.set(id, list);
  }
  const all: PackagePatch[] = targeted.map(({ patch }) => patch);
  // Non-enumerable, so the result still deep-equals a plain array of patches.
  const forPatient = (id: string): PackagePatch[] => [...(byPatient.get(id) ?? [])];
  return Object.defineProperty(all, 'forPatient', { value: forPatient, enumerable: false }) as LoadedPatches;
}
