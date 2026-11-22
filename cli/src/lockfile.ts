import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Ledger, LedgerEntry } from './types.js';

/**
 * The ledger: package-lock.json / npm-shrinkwrap.json (lockfile v2 and v3),
 * read exactly as npm records it.
 */

export class LedgerError extends Error {
  override name = 'LedgerError';
}

const LOCKFILES = ['npm-shrinkwrap.json', 'package-lock.json'] as const;

const FLAGS = ['dev', 'optional', 'devOptional', 'peer', 'inBundle', 'link', 'hasInstallScript'] as const;

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** npm-shrinkwrap.json wins over package-lock.json, as in npm. */
export function findLockfile(dir: string): string | undefined {
  for (const name of LOCKFILES) {
    const file = path.resolve(dir, name);
    if (isFile(file)) return file;
  }
  return undefined;
}

/**
 * The real package name for a lockfile key: whatever follows the last
 * `node_modules/` segment (two segments for `@scope/name`). Keys without a
 * `node_modules/` segment (workspace folders) yield their last segment(s).
 */
export function nameFromPath(lockPath: string): string {
  const segments = lockPath.split('/');
  for (let i = segments.length - 2; i >= 0; i--) {
    if (segments[i] !== 'node_modules') continue;
    return scopedNameAt(segments, i + 1);
  }
  // No node_modules segment: a workspace folder such as "packages/@s/foo".
  const last = segments.length - 1;
  const parent = segments[last - 1];
  if (parent !== undefined && parent.startsWith('@')) return `${parent}/${segments[last] ?? ''}`;
  return segments[last] ?? '';
}

function scopedNameAt(segments: string[], i: number): string {
  const first = segments[i] ?? '';
  const second = segments[i + 1];
  return first.startsWith('@') && second !== undefined ? `${first}/${second}` : first;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const REGENERATE = 'Regenerate it with npm 7 or newer: `npm install --package-lock-only`.';

/** Pure: lockfile JSON → Ledger. Throws LedgerError for anything npm would not accept. */
export function parseLedger(json: unknown, lockfilePath: string, root: string): Ledger {
  const file = path.basename(lockfilePath);
  if (!isRecord(json)) throw new LedgerError(`${file} is not a JSON object. ${REGENERATE}`);
  const version = json.lockfileVersion;
  if (version === 1) {
    throw new LedgerError(`${file} uses lockfileVersion 1, which does not record every installed package. ${REGENERATE}`);
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 2) {
    throw new LedgerError(`${file} has no usable lockfileVersion (found ${JSON.stringify(version)}). ${REGENERATE}`);
  }
  const packages = json.packages;
  if (!isRecord(packages)) {
    throw new LedgerError(`${file} has no "packages" section. ${REGENERATE}`);
  }

  const entries: LedgerEntry[] = [];
  for (const [key, raw] of Object.entries(packages)) {
    if (key === '') continue;
    if (!isRecord(raw)) throw new LedgerError(`${file}: entry "${key}" is not an object. ${REGENERATE}`);
    const entry: LedgerEntry = {
      path: key,
      name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : nameFromPath(key),
      version: typeof raw.version === 'string' ? raw.version : '',
    };
    if (typeof raw.integrity === 'string') entry.integrity = raw.integrity;
    if (typeof raw.resolved === 'string') entry.resolved = raw.resolved;
    for (const flag of FLAGS) {
      const value = raw[flag];
      if (typeof value === 'boolean') entry[flag] = value;
    }
    entries.push(entry);
  }
  return { lockfilePath, lockfileVersion: version, root, entries };
}

/** Finds, reads and parses the project's lockfile. */
export function readLedger(dir: string): Ledger {
  const root = path.resolve(dir);
  const lockfilePath = findLockfile(root);
  if (!lockfilePath) {
    throw new LedgerError(
      `No package-lock.json or npm-shrinkwrap.json in ${root}. Create one with \`npm install --package-lock-only\`.`,
    );
  }
  let text: string;
  try {
    text = readFileSync(lockfilePath, 'utf8');
  } catch (error) {
    throw new LedgerError(`Cannot read ${lockfilePath}: ${(error as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    throw new LedgerError(
      `${path.basename(lockfilePath)} is not valid JSON (${(error as Error).message}). Resolve merge conflicts or regenerate it with \`npm install --package-lock-only\`.`,
    );
  }
  return parseLedger(json, lockfilePath, root);
}
