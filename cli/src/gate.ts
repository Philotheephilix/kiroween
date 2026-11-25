import { statSync } from 'node:fs';
import path from 'node:path';
import { findLockfile, nameFromPath, readLedger } from './lockfile.js';
import type { PatientResult, ScanResult, ScanSummary } from './types.js';

/**
 * What the CLI and the MCP server decide around a scan
 * (.kiro/specs/cli-and-ci, Requirements 1.7–1.9 and 3): which project is
 * meant, whether the scan examined anything at all, and the gate's verdict.
 * Every refusal is a GateError: one line, exit 2 (or an isError tool result).
 */

export class GateError extends Error {
  override name = 'GateError';
}

const LOCKFILE_NAMES = new Set(['package-lock.json', 'npm-shrinkwrap.json']);
/** A directory that belongs to another package manager is never walked past: the scan explains it. */
const FOREIGN = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', '.pnp.cjs', '.pnp.js'];

export interface ProjectLocation {
  /** The project root to scan. */
  dir: string;
  /** Set when `dir` was found by walking up from the requested directory. */
  requested?: string;
}

function kind(file: string): 'dir' | 'file' | undefined {
  try {
    const stat = statSync(file);
    return stat.isDirectory() ? 'dir' : 'file';
  } catch {
    return undefined;
  }
}

/**
 * Resolves what the user pointed at to a project root, as npm does: a
 * lockfile path means its directory; a directory without a lockfile means the
 * nearest ancestor with one. When no ancestor has one either, the directory
 * itself is returned and the scan reports what is missing.
 */
export function locateProject(target: string): ProjectLocation {
  const requested = path.resolve(target);
  const found = kind(requested);
  if (found === undefined) throw new GateError(`${requested} does not exist`);
  if (found === 'file') {
    if (LOCKFILE_NAMES.has(path.basename(requested))) return { dir: path.dirname(requested) };
    throw new GateError(`${requested} is a file, not a directory: pass the project directory (or its package-lock.json)`);
  }
  const isProject = (dir: string): boolean => findLockfile(dir) !== undefined || FOREIGN.some((f) => kind(path.join(dir, f)) !== undefined);
  if (isProject(requested)) return { dir: requested };
  for (let dir = path.dirname(requested); ; dir = path.dirname(dir)) {
    if (isProject(dir)) return { dir, requested };
    if (path.dirname(dir) === dir) return { dir: requested };
  }
}

/** `--cache` must name an existing directory: a typo would silently mean "empty cache". */
export function checkCacheDir(dir: string): void {
  const found = kind(dir);
  if (found === undefined) throw new GateError(`--cache ${dir} does not exist (pass the npm cache root, the folder that holds _cacache)`);
  if (found === 'file') throw new GateError(`--cache ${dir} is a file, not a directory (pass the npm cache root, the folder that holds _cacache)`);
}

// ───────────────────────────── --only ─────────────────────────────

const ANOMALY_SUFFIX = /\.(?:c?js|mjs|json|node)$/;

/** Mirrors scan.ts `selected()` for one name: the package itself, or an anomaly impersonating it. */
function matches(p: PatientResult, name: string): boolean {
  if (p.name === name || nameFromPath(p.id) === name) return true;
  const looksAnomalous = ANOMALY_SUFFIX.test(p.name) || p.name.includes('/node_modules') || p.name.startsWith('.bin/');
  if (!looksAnomalous) return false;
  const bare = p.name.replace(ANOMALY_SUFFIX, '');
  const last = bare.split('/').pop() ?? bare;
  const owner = bare.replace(/\/node_modules$/, '');
  return [bare, last, owner].includes(name);
}

export function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** The closest known name within a typo's reach, if any. */
export function closest(name: string, known: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.max(2, Math.floor(name.length / 3)) + 1;
  for (const candidate of new Set(known)) {
    const d = levenshtein(name, candidate);
    if (d < bestDistance || (d === bestDistance && best !== undefined && candidate < best)) {
      best = candidate;
      bestDistance = d;
    }
  }
  return best;
}

function ledgerNames(result: ScanResult): string[] {
  const names = [...result.patients.map((p) => p.name), ...result.absent.map((a) => a.name)];
  try {
    names.push(...readLedger(result.root).entries.map((e) => e.name));
  } catch {
    // The result alone still names what was examined.
  }
  return names;
}

/**
 * One line when an `only` name matched no installed package (a typo would
 * otherwise pass the gate with nothing examined), else undefined.
 * `label` is how the caller spells the option ("--only", or "only" for MCP).
 */
export function onlyError(result: ScanResult, only: readonly string[], label = '--only'): string | undefined {
  const unmatched = only.filter((name) => !result.patients.some((p) => matches(p, name)));
  if (unmatched.length === 0) return undefined;
  const known = ledgerNames(result);
  const hints = unmatched.map((name) => {
    const at = name.lastIndexOf('@');
    if (at > 0) return `${label} takes package names without a version: try ${name.slice(0, at)}`;
    const absent = result.absent.find((a) => a.name === name);
    if (absent) return `${name} is in the lockfile but not installed (${absent.reason}); run npm ci first`;
    const guess = closest(name, known);
    return guess ? `did you mean ${guess}?` : undefined;
  });
  const said = hints.filter((h): h is string => h !== undefined);
  const names = unmatched.join(', ');
  return `${label} ${names} matched no installed package${said.length > 0 ? ` (${[...new Set(said)].join('; ')})` : ''}`;
}

/** One line when the ledger lists packages but none is installed (npm ci was forgotten), else undefined. */
export function emptyScanError(result: ScanResult): string | undefined {
  if (result.summary.examined > 0 || result.absent.length === 0) return undefined;
  return `node_modules is missing or empty: run npm ci first (${result.absent.length} ${result.absent.length === 1 ? 'package' : 'packages'} in ${path.basename(result.lockfile)}, none installed in ${result.root})`;
}

// ───────────────────────────── the verdict ─────────────────────────────

/** No body could be verified: nothing ALIVE, nothing condemned, at least one UNKNOWN. */
export function nothingVerified(s: ScanSummary): boolean {
  return s.alive === 0 && s.monster === 0 && s.unknown > 0;
}

/**
 * The gate's verdict: a scan that verified nothing is UNKNOWN (exit 3) even
 * without --strict, because a pass would mean nothing. Otherwise unchanged.
 */
export function gateResult(result: ScanResult): ScanResult {
  if (result.verdict !== 'ALIVE' || !nothingVerified(result.summary)) return result;
  return { ...result, verdict: 'UNKNOWN' };
}
