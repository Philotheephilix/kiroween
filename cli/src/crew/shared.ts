import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { applyPatch, diffLines } from 'diff';
import { severityOf } from '../catalogue.js';
import type { FindingCode } from '../catalogue.js';
import { sortFindings, voteFrom } from '../verdict.js';
import type {
  Body,
  ExamContext,
  Examiner,
  Finding,
  FileFingerprint,
  ExaminerId,
  OrganId,
  OrganReport,
  PackageManifest,
  PackagePatch,
  Patient,
  Severity,
} from '../types.js';

// ───────────────────────────── install scripts ─────────────────────────────

/** Lifecycle scripts npm runs when it installs a registry dependency. */
export const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall'] as const;
export type InstallScript = (typeof INSTALL_SCRIPTS)[number];

/** Lifecycle scripts npm does not run for registry dependencies (compared at warn). */
export const PREPARE_SCRIPTS = ['preprepare', 'prepare', 'postprepare'] as const;

/** What npm sets `scripts.install` to when a package root holds a *.gyp file. */
export const IMPLICIT_GYP_SCRIPT = 'node-gyp rebuild';

/** The non-empty string scripts of a manifest (npm skips empty and non-string ones). */
export function scriptsOf(manifest: PackageManifest | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const scripts: unknown = manifest?.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return out;
  for (const [name, value] of Object.entries(scripts as Record<string, unknown>)) {
    if (typeof value === 'string' && value !== '') out[name] = value;
  }
  return out;
}

/** Root-level `*.gyp` files, as npm's `glob('*.gyp')` sees them (no dotfiles, no subdirectories). */
export function rootGypFiles(files: Set<string> | Map<string, unknown>): string[] {
  return [...files.keys()].filter((f) => !f.includes('/') && !f.startsWith('.') && f.endsWith('.gyp')).sort();
}

/**
 * The install scripts npm would run for this manifest + file set, including
 * the implicit `node-gyp rebuild` npm adds when a root *.gyp file exists, no
 * install/preinstall script is declared and `gypfile` is not false
 * (@npmcli/package-json normalize, step "gypfile").
 */
export function publishedInstallScripts(
  m: PackageManifest,
  files: Set<string> | Map<string, unknown>,
): Record<string, string> {
  const scripts = scriptsOf(m);
  const out: Record<string, string> = {};
  for (const name of INSTALL_SCRIPTS) {
    const script = scripts[name];
    if (script !== undefined) out[name] = script;
  }
  if (out['install'] === undefined && out['preinstall'] === undefined && m.gypfile !== false && rootGypFiles(files).length > 0) {
    out['install'] = IMPLICIT_GYP_SCRIPT;
  }
  return out;
}

// ───────────────────────────── file kinds ─────────────────────────────

/** Sources that Node, a bundler or a test runner load as JavaScript. */
const SCRIPT_EXTENSIONS = new Set(['js', 'cjs', 'mjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'vue', 'svelte', 'coffee']);
/** Native code: addons, shared libraries, executables, WebAssembly. */
const NATIVE_EXTENSIONS = new Set(['node', 'wasm', 'exe', 'dll', 'so', 'dylib']);
/** Code run by a shell, an interpreter or a build tool. */
const TOOL_CODE_EXTENSIONS = new Set(['sh', 'bash', 'zsh', 'fish', 'cmd', 'bat', 'ps1', 'vbs', 'py', 'pl', 'rb', 'php', 'gyp', 'gypi']);

/**
 * Kinds nothing loads as code unless it names them explicitly: documentation,
 * images, fonts, styles, type declarations, source maps and plain data. The
 * only additions byte-diff treats as data (FILE_ADDED_DATA); every other
 * added file is judged as code. `json` counts only when it is not a
 * package.json and shares no stem with a published module (see resolutionShadow).
 */
const INERT_EXTENSIONS = new Set([
  'md', 'markdown', 'txt', 'text', 'rst', 'adoc', 'pdf', 'log',
  'map', 'flow',
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'ico', 'webp', 'bmp', 'avif', 'tif', 'tiff',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'css', 'scss', 'sass', 'less', 'styl', 'html', 'htm',
  'json', 'yml', 'yaml', 'toml', 'csv', 'tsv', 'xml', 'ini', 'cfg',
]);
/** Files operating systems drop into folders someone browsed. */
const INERT_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
/** README.ko, LICENSE-MIT.old, CHANGELOG.old…: documentation by name, whatever the extension says (but with one: an extension-less name is loadable by exact path). */
const DOC_NAME = /^(?:licen[cs]e|readme|changelog|changes|history|authors|contributors|notice|copying|patents|security|contributing)[.-]/i;

function baseName(file: string): string {
  return posix.basename(file).toLowerCase();
}

/** The lowercase extension without its dot; '' for extension-less names and bare dotfiles. */
function extensionOf(base: string): string {
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1);
}

function isDeclarationFile(base: string): boolean {
  return /\.d\.[cm]?ts$/.test(base);
}

/** JavaScript-family source by name: what Node's loaders, bundlers and directory loaders pick up. Type declarations excluded. */
export function isScriptFile(file: string): boolean {
  const base = baseName(file);
  return !isDeclarationFile(base) && SCRIPT_EXTENSIONS.has(extensionOf(base));
}

/** A native addon, shared library, executable or WebAssembly module, by name. */
export function isNativeFile(file: string): boolean {
  const base = baseName(file);
  return /\.so(\.\d+)+$/.test(base) || NATIVE_EXTENSIONS.has(extensionOf(base));
}

/** Would Node, a bundler, a shell or a native loader treat this path as code? */
export function isCodeLike(file: string): boolean {
  const base = baseName(file);
  return isScriptFile(file) || isNativeFile(file) || TOOL_CODE_EXTENSIONS.has(extensionOf(base));
}

/** An extension-less name that is not a dotfile: Node's require('./x') tries exactly this path first. */
export function isBareFile(file: string): boolean {
  const base = posix.basename(file);
  return !base.startsWith('.') && !base.includes('.');
}

/** A package.json at any depth: Node reads main, exports, imports and type from every one of them. */
export function isManifestFile(file: string): boolean {
  return posix.basename(file) === 'package.json';
}

/** Python's bytecode cache of a published module: `__pycache__/x.cpython-313.pyc` (or `x.pyc`) beside a published `x.py`. */
export function isPythonCacheOf(file: string, published: { has(file: string): boolean }): boolean {
  const parts = file.split('/');
  const base = parts.pop() ?? '';
  if (!/\.py[co]$/i.test(base)) return false;
  let module = base.replace(/\.py[co]$/i, '');
  if (parts.at(-1) === '__pycache__') {
    parts.pop();
    module = module.split('.')[0] ?? module;
  }
  return module !== '' && published.has([...parts, `${module}.py`].join('/'));
}

/**
 * Is an added file one of the inert kinds (by name)? Dotfiles without an
 * extension (.DS_Store, .gitignore, .eslintcache) count as inert: Node never
 * resolves them unless asked for them by name, and resolutionShadow catches
 * the names it would resolve.
 */
export function isInertFile(file: string): boolean {
  const base = baseName(file);
  if (isDeclarationFile(base) || INERT_NAMES.has(base)) return true;
  if (isCodeLike(file)) return false;
  if (base.startsWith('.') && !base.slice(1).includes('.')) return true;
  if (DOC_NAME.test(base) && extensionOf(base) !== '') return true;
  return INERT_EXTENSIONS.has(extensionOf(base));
}

/** The layout of a true body, as Node's resolver and native loaders see it. */
export interface PublishedShape {
  /** Every published file path. */
  files: { has(file: string): boolean };
  /** Every directory that holds a published file, at any depth ('' for the root). */
  dirs: Set<string>;
  /** Directories that hold a published native binary (prebuilds/linux-x64, vendor…). */
  nativeDirs: Set<string>;
}

/** Extensions Node's CommonJS resolver appends to a request, in order. */
const RESOLVED_EXTENSIONS = ['.js', '.json', '.node'] as const;

export function dirOf(file: string): string {
  const at = file.lastIndexOf('/');
  return at === -1 ? '' : file.slice(0, at);
}

export function publishedShape(files: Map<string, unknown>): PublishedShape {
  const dirs = new Set<string>(['']);
  const nativeDirs = new Set<string>();
  for (const file of files.keys()) {
    for (let at = file.indexOf('/'); at !== -1; at = file.indexOf('/', at + 1)) dirs.add(file.slice(0, at));
    if (isNativeFile(file)) nativeDirs.add(dirOf(file));
  }
  return { files, dirs, nativeDirs };
}

/**
 * Why Node would load an added file in place of, or on the way to, published
 * code; undefined when it would not. Covers:
 *  - a file inside a folder that replaced a published file (`index.js/index.js`);
 *  - a file under `<dir>/node_modules/` where `<dir>` holds published code, which
 *    Node searches first for that code's dependencies;
 *  - a file answering a request published code makes: Node's CommonJS resolver
 *    tries `x`, `x.js`, `x.json`, `x.node`, then the folder `x/`, so an
 *    extension-less `src/common` beats the published `src/common.js`, a `full.js`
 *    beats the published `full/index.js`, and a `.json` sharing a stem with a
 *    published module is never plain data.
 */
export function resolutionShadow(file: string, shape: PublishedShape): string | undefined {
  const parts = file.split('/');
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    if (shape.files.has(dir)) return `it sits in ${dir}/, a folder that replaced the published file ${dir}`;
  }
  for (let i = 1; i < parts.length - 1; i++) {
    if (parts[i] !== 'node_modules') continue;
    const owner = parts.slice(0, i).join('/');
    if (shape.dirs.has(owner)) return `it sits in ${owner}/node_modules/, where Node looks first for the dependencies of the published code in ${owner}/`;
  }
  // The published answer to require('./request'), in resolution order: 1 = request.js … 3 = request.node, 4 = request/.
  const published = (request: string): { rank: number; what: string } | undefined => {
    for (const [i, ext] of RESOLVED_EXTENSIONS.entries()) if (shape.files.has(`${request}${ext}`)) return { rank: i + 1, what: `the published ${request}${ext}` };
    return shape.dirs.has(request) ? { rank: 4, what: `the published folder ${request}/` } : undefined;
  };
  const exact = published(file);
  if (exact) return `require('./${file}') loads it before ${exact.what}`;
  for (const [i, ext] of RESOLVED_EXTENSIONS.entries()) {
    if (!file.endsWith(ext) || file.length === ext.length) continue;
    const request = file.slice(0, -ext.length);
    const answer = published(request);
    if (!answer) continue;
    return answer.rank > i + 1 ? `require('./${request}') loads it before ${answer.what}` : `it answers require('./${request}') next to ${answer.what}`;
  }
  return undefined;
}

/** Content sniff for code with an unhelpful name: hashbang scripts and native executables. */
export function looksExecutable(buf: Buffer | undefined): boolean {
  return !!buf && (buf.subarray(0, 2).toString('latin1') === '#!' || looksNative(buf));
}

/** Content sniff for a native executable, shared library or WebAssembly module (ELF, Mach-O, PE, wasm). A hashbang script is not native. */
export function looksNative(buf: Buffer | undefined): boolean {
  if (!buf || buf.length < 2) return false;
  if (buf.subarray(0, 2).toString('latin1') === 'MZ') return true; // PE executable
  if (buf.length < 4) return false;
  const magic = buf.readUInt32BE(0);
  return (
    magic === 0x7f454c46 || // ELF
    magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe || // Mach-O
    magic === 0xcafebabe || // Mach-O universal
    magic === 0x0061736d // WebAssembly
  );
}

// ───────────────────────────── node-gyp-build ─────────────────────────────

/** Does one of these install scripts run node-gyp-build (directly, or after env setup such as cross-env)? */
export function runsNodeGypBuild(scripts: Record<string, string>): boolean {
  return Object.values(scripts).some((s) => /(?:^|[\s;&|(])node-gyp-build(?=$|[\s;&|)])/.test(s));
}

/** What node-gyp-build matches prebuilds against (its module-level constants, for the running Node). */
export interface PrebuildHost {
  platform: string;
  arch: string;
  abi: string;
  uv: string;
  armv: string;
  libc: string;
}

let thisHost: PrebuildHost | undefined;

/** The host as node-gyp-build sees it when Node runs it (runtime "node"). */
export function prebuildHost(): PrebuildHost {
  if (!thisHost) {
    const vars = (process.config as { variables?: { arm_version?: unknown } }).variables;
    const armv = process.arch === 'arm64' ? '8' : typeof vars?.arm_version === 'string' ? vars.arm_version : '';
    thisHost = {
      platform: process.platform,
      arch: process.arch,
      abi: process.versions.modules ?? '',
      uv: (process.versions.uv ?? '').split('.')[0] ?? '',
      armv,
      libc: process.platform === 'linux' && existsSync('/etc/alpine-release') ? 'musl' : 'glibc',
    };
  }
  return thisHost;
}

/**
 * The published prebuild node-gyp-build 4.x would load for `host` from
 * `<dir>prebuilds/` (dir '' or ending in '/'), or undefined: the first
 * matching `<platform>-<arch>[+arch]` folder (single-arch first), then any
 * `*.node` in it whose tags (runtime, napi, abiN, uvN, armvN, glibc/musl)
 * suit the host.
 */
export function hostPrebuild(files: Iterable<string>, dir: string, host: PrebuildHost = prebuildHost()): string | undefined {
  const prefix = `${dir}prebuilds/`;
  const byTuple = new Map<string, string[]>();
  for (const file of files) {
    if (!file.startsWith(prefix)) continue;
    const [tuple, name, ...rest] = file.slice(prefix.length).split('/');
    if (tuple === undefined || name === undefined || rest.length > 0) continue;
    byTuple.set(tuple, [...(byTuple.get(tuple) ?? []), name]);
  }
  const tuples = [...byTuple.keys()]
    .map((name) => {
      const parts = name.split('-');
      const architectures = parts[1]?.split('+') ?? [];
      return parts.length === 2 && parts[0] && architectures.every(Boolean) ? { name, platform: parts[0], architectures } : undefined;
    })
    .filter((t): t is { name: string; platform: string; architectures: string[] } => !!t && t.platform === host.platform && t.architectures.includes(host.arch))
    .sort((a, b) => a.architectures.length - b.architectures.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const [tuple] = tuples;
  if (!tuple) return undefined;
  const names = [...(byTuple.get(tuple.name) ?? [])].sort();
  const winner = names.find((name) => {
    const tags = name.split('.');
    if (tags.pop() !== 'node') return false;
    const napi = tags.includes('napi');
    for (const tag of tags) {
      if (tag === 'node' || tag === 'electron' || tag === 'node-webkit') {
        if (tag !== 'node') return false;
      } else if (/^abi\d/.test(tag)) {
        if (tag.slice(3) !== host.abi && !napi) return false;
      } else if (/^uv\d/.test(tag)) {
        if (tag.slice(2) !== host.uv) return false;
      } else if (/^armv\d/.test(tag)) {
        if (tag.slice(4) !== host.armv) return false;
      } else if (tag === 'glibc' || tag === 'musl') {
        if (tag !== host.libc) return false;
      }
    }
    return true;
  });
  return winner === undefined ? undefined : `${prefix}${tuple.name}/${winner}`;
}

/** Text heuristic: no NUL byte in the first 8 KiB. */
export function isProbablyText(buf: Buffer): boolean {
  return !buf.subarray(0, 8192).includes(0);
}

// ───────────────────────────── text evidence ─────────────────────────────

/** Longest line shown in evidence, prefix included. */
export const EVIDENCE_LINE_MAX = 160;
/** Beyond this edit distance diffs fall back to a multiset comparison (deterministic, unlike a timeout). */
const MAX_EDIT_LENGTH = 1000;

/**
 * Evidence stays bounded: no line diff, JSON comparison or excerpt for a file
 * above either limit (the verdict never needs one: it comes from fingerprints).
 */
export const DIFF_MAX_BYTES = 1024 * 1024;
export const DIFF_MAX_LINES = 20_000;
/** Explanations (patch-package, npm's shebang fix) and content sniffs never read a file larger than this. */
export const READ_MAX_BYTES = 32 * 1024 * 1024;

/** Number of lines in a buffer, counted without decoding it. */
export function lineCount(buf: Buffer): number {
  if (buf.length === 0) return 0;
  let n = 0;
  for (let at = buf.indexOf(0x0a); at !== -1; at = buf.indexOf(0x0a, at + 1)) n++;
  return buf[buf.length - 1] === 0x0a ? n : n + 1;
}

/** Why a text is too large for a line diff, or undefined when it is small enough. */
export function tooLargeToDiff(...bufs: Buffer[]): string | undefined {
  const bytes = Math.max(...bufs.map((b) => b.length));
  if (bytes > DIFF_MAX_BYTES) return `file too large (${bytes} bytes)`;
  const lines = Math.max(...bufs.map(lineCount));
  if (lines > DIFF_MAX_LINES) return `file too large (${lines} lines)`;
  return undefined;
}

/** Cut a text to `max` characters, marking the cut. */
export function clipText(text: string, max = 2000): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** C0/C1 controls (except tab), bidi marks/overrides/isolates, line separators and BOM. */
const UNPRINTABLE = new RegExp('[\\u0000-\\u0008\\u000a-\\u001f\\u007f-\\u009f\\u200e\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069\\ufeff]', 'g');

/**
 * Escape control and bidi characters so quoted file contents cannot repaint
 * the terminal or hide code (Trojan Source). Tabs are kept.
 */
export function printable(text: string): string {
  return text.replace(UNPRINTABLE, (c) =>
    `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Clip a line to `max` characters around `focus` (an index where the interesting part starts). */
export function clipLine(line: string, focus = 0, max = EVIDENCE_LINE_MAX): string {
  if (line.length <= max) return line;
  let start = Math.max(0, focus - 40);
  if (start + max > line.length) start = line.length - max;
  let out = line.slice(start, start + max);
  if (start > 0) out = '…' + out.slice(1);
  if (start + max < line.length) out = out.slice(0, -1) + '…';
  return out;
}

/** One quoted evidence line: prefix + printable, clipped text. */
export function evidenceLine(prefix: string, text: string, focus = 0): string {
  const room = EVIDENCE_LINE_MAX - prefix.length;
  return prefix + clipLine(printable(clipLine(text, focus, room)), 0, room);
}

export interface ChangedLine {
  op: '+' | '-';
  text: string;
  /** 1-based line number: in the new text for '+', in the old text for '-'. */
  lineNo: number;
  /** Index where this line starts to differ from its paired line (0 when unpaired). */
  focus: number;
}

function splitLines(value: string): string[] {
  if (value === '') return [];
  const parts = value.split('\n');
  if (parts[parts.length - 1] === '') parts.pop();
  return parts.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
}

function commonPrefixLength(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/** Fallback for huge rewrites: lines that are not matched one-for-one on the other side. */
function multisetChanges(before: string, after: string): ChangedLine[] {
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  const count = (lines: string[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const l of lines) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const oldCounts = count(oldLines);
  const newCounts = count(newLines);
  const out: ChangedLine[] = [];
  oldLines.forEach((text, i) => {
    const left = newCounts.get(text) ?? 0;
    if (left > 0) newCounts.set(text, left - 1);
    else out.push({ op: '-', text, lineNo: i + 1, focus: 0 });
  });
  newLines.forEach((text, i) => {
    const left = oldCounts.get(text) ?? 0;
    if (left > 0) oldCounts.set(text, left - 1);
    else out.push({ op: '+', text, lineNo: i + 1, focus: 0 });
  });
  return out;
}

/** The changed lines between two texts (jsdiff `diffLines`, a missing final newline ignored). */
export function changedLines(before: string, after: string): ChangedLine[] {
  const changes = diffLines(before, after, { ignoreNewlineAtEof: true, maxEditLength: MAX_EDIT_LENGTH });
  if (!changes) return multisetChanges(before, after);
  const out: ChangedLine[] = [];
  let oldNo = 1;
  let newNo = 1;
  changes.forEach((change, i) => {
    if (!change.added && !change.removed) {
      oldNo += change.count;
      newNo += change.count;
      return;
    }
    const partner = change.removed ? changes[i + 1] : changes[i - 1];
    const partnerLines = change.removed ? (partner?.added ? splitLines(partner.value) : []) : partner?.removed ? splitLines(partner.value) : [];
    splitLines(change.value).forEach((text, k) => {
      const paired = partnerLines[k];
      const focus = paired === undefined ? 0 : commonPrefixLength(text, paired);
      if (change.removed) out.push({ op: '-', text, lineNo: oldNo++, focus });
      else out.push({ op: '+', text, lineNo: newNo++, focus });
    });
  });
  return out;
}

/**
 * A line-diff excerpt: up to `maxLines` lines prefixed "+ " / "- ", each at
 * most 160 characters (long lines are clipped around the change).
 */
export function lineDiffExcerpt(before: string, after: string, maxLines = 12): { added: number; removed: number; excerpt: string } {
  const lines = changedLines(before, after);
  const added = lines.filter((l) => l.op === '+').length;
  const removed = lines.length - added;
  const limit = Math.max(1, maxLines);
  const shown = lines.length > limit ? lines.slice(0, limit - 1) : lines;
  const excerpt = shown.map((l) => evidenceLine(`${l.op} `, l.text, l.focus));
  if (lines.length > shown.length) excerpt.push(`… ${lines.length - shown.length} more changed lines`);
  return { added, removed, excerpt: excerpt.join('\n') };
}

export interface JsonChange {
  op: '+' | '-';
  /** Dotted key path; non-identifier keys are quoted, e.g. dependencies."@s/x". */
  path: string;
  value: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Nesting depth below which jsonChanges stops naming keys and compares whole values. */
const JSON_WALK_DEPTH = 32;
/** Values compared node by node before jsonEqual gives up (a hostile file can be 10 000 levels deep or a million keys wide). */
const JSON_EQUAL_BUDGET = 200_000;
/** JSON changes kept for the excerpt; the rest are only counted. */
const JSON_CHANGES_KEPT = 64;

/**
 * Structural equality of two JSON.parse results, iterative (no recursion, so
 * no stack overflow at any depth), key order ignored. Undefined when the
 * values are too large to compare within the budget.
 */
export function jsonEqual(a: unknown, b: unknown, budget = JSON_EQUAL_BUDGET): boolean | undefined {
  const stack: [unknown, unknown][] = [[a, b]];
  let steps = 0;
  while (stack.length > 0) {
    if (++steps > budget) return undefined;
    const [x, y] = stack.pop() as [unknown, unknown];
    if (x === y) continue;
    if (Array.isArray(x) || Array.isArray(y)) {
      if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
      for (let i = 0; i < x.length; i++) stack.push([x[i], y[i]]);
      continue;
    }
    if (!isPlainObject(x) || !isPlainObject(y)) return false;
    const keys = Object.keys(x);
    if (keys.length !== Object.keys(y).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(y, key)) return false;
      stack.push([x[key], y[key]]);
    }
  }
  return true;
}

/**
 * JSON text of a JSON.parse result, at most `max` characters, built
 * iteratively: safe for values of any depth or size (JSON.stringify overflows
 * the stack on deep values).
 */
export function jsonPreview(value: unknown, max = EVIDENCE_LINE_MAX): string {
  interface Frame {
    close: string;
    keys: string[] | undefined;
    holder: unknown[] | Record<string, unknown>;
    next: number;
  }
  const frames: Frame[] = [];
  let out = '';
  let pending: { value: unknown } | undefined = { value };
  while (out.length <= max) {
    if (pending) {
      const v = pending.value;
      pending = undefined;
      if (Array.isArray(v)) {
        out += '[';
        frames.push({ close: ']', keys: undefined, holder: v, next: 0 });
      } else if (isPlainObject(v)) {
        out += '{';
        frames.push({ close: '}', keys: Object.keys(v), holder: v, next: 0 });
      } else {
        out += typeof v === 'string' ? JSON.stringify(v.length > max ? v.slice(0, max + 1) : v) : (JSON.stringify(v) ?? 'null');
      }
      continue;
    }
    const top = frames.at(-1);
    if (!top) break;
    const size = top.keys ? top.keys.length : (top.holder as unknown[]).length;
    if (top.next >= size) {
      out += top.close;
      frames.pop();
      continue;
    }
    if (top.next > 0) out += ',';
    if (top.keys) {
      const key = top.keys[top.next] as string;
      out += `${JSON.stringify(key.length > max ? key.slice(0, max + 1) : key)}:`;
      pending = { value: (top.holder as Record<string, unknown>)[key] };
    } else {
      pending = { value: (top.holder as unknown[])[top.next] };
    }
    top.next++;
  }
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

interface JsonWalk {
  kept: JsonChange[];
  added: Set<string>;
  removed: Set<string>;
  total: number;
}

function recordJsonChange(walk: JsonWalk, change: JsonChange): void {
  walk.total++;
  (change.op === '+' ? walk.added : walk.removed).add(change.path);
  if (walk.kept.length < JSON_CHANGES_KEPT) walk.kept.push(change);
}

/** Key-level walk, recursing only through objects and only JSON_WALK_DEPTH deep; deeper values are compared whole. */
function walkJson(a: unknown, b: unknown, path: string, depth: number, walk: JsonWalk): void {
  if (isPlainObject(a) && isPlainObject(b) && depth < JSON_WALK_DEPTH) {
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      const segment = /^[A-Za-z_$][\w$-]*$/.test(key) ? key : JSON.stringify(clipText(key, EVIDENCE_LINE_MAX));
      const at = path === '' ? segment : `${path}.${segment}`;
      if (!Object.hasOwn(b, key)) recordJsonChange(walk, { op: '-', path: at, value: a[key] });
      else if (!Object.hasOwn(a, key)) recordJsonChange(walk, { op: '+', path: at, value: b[key] });
      else walkJson(a[key], b[key], at, depth + 1, walk);
    }
    return;
  }
  if (jsonEqual(a, b) === true) return;
  const at = path === '' ? '(root)' : path;
  recordJsonChange(walk, { op: '-', path: at, value: a });
  recordJsonChange(walk, { op: '+', path: at, value: b });
}

/**
 * Key-level changes between two JSON texts (as JSON.parse sees them, so
 * duplicate keys resolve the way npm reads them). Undefined when either side
 * is not JSON. Bounded at any depth or width: `changes` keeps the first 64,
 * `count` counts them all.
 */
export function jsonChanges(before: string, after: string, maxLines = 12): { changes: JsonChange[]; count: number; summary: string; excerpt: string } | undefined {
  let a: unknown;
  let b: unknown;
  try {
    a = JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    return undefined;
  }
  const walk: JsonWalk = { kept: [], added: new Set(), removed: new Set(), total: 0 };
  walkJson(a, b, '', 0, walk);
  const changed = [...walk.added].filter((p) => walk.removed.has(p)).length;
  const parts = [
    walk.added.size - changed > 0 ? `${plural(walk.added.size - changed, 'key')} added` : '',
    walk.removed.size - changed > 0 ? `${plural(walk.removed.size - changed, 'key')} removed` : '',
    changed > 0 ? `${plural(changed, 'value')} changed` : '',
  ].filter((p) => p !== '');
  const limit = Math.max(1, maxLines);
  const shown = walk.total > limit ? walk.kept.slice(0, limit - 1) : walk.kept;
  const lines = shown.map((c) => evidenceLine(`${c.op} `, `${clipText(c.path, EVIDENCE_LINE_MAX)}: ${jsonPreview(c.value)}`));
  if (walk.total > shown.length) lines.push(`… ${walk.total - shown.length} more changed values`);
  return {
    changes: walk.kept,
    count: walk.total,
    summary: parts.length > 0 ? parts.join(', ') : 'formatting only',
    excerpt: lines.length > 0 ? lines.join('\n') : 'same JSON, different bytes (whitespace or key order)',
  };
}

/** The first lines of a text, as "+ " evidence (for files that were added whole). */
export function addedFileExcerpt(text: string, maxLines = 12): string {
  const lines = splitLines(text);
  const limit = Math.max(1, maxLines);
  const shown = lines.length > limit ? lines.slice(0, limit - 1) : lines;
  const out = shown.map((l) => evidenceLine('+ ', l));
  if (lines.length > shown.length) out.push(`… ${lines.length - shown.length} more lines`);
  return out.join('\n');
}

/**
 * The lines `after` adds to `before` (undefined or binary: every line), at a
 * bounded cost: a line diff within the diff limits, a linear multiset
 * comparison above them. Callers cap the sizes they read (READ_MAX_BYTES).
 */
export function addedLines(before: Buffer | undefined, after: Buffer): ChangedLine[] {
  const text = after.toString('utf8');
  if (!before || !isProbablyText(before)) return allLinesAdded(text);
  const old = before.toString('utf8');
  const lines = tooLargeToDiff(before, after) ? multisetChanges(old, text) : changedLines(old, text);
  return lines.filter((l) => l.op === '+');
}

/** All lines of a text as added lines (for files that did not exist in the true body). */
export function allLinesAdded(text: string): ChangedLine[] {
  return splitLines(text).map((t, i) => ({ op: '+', text: t, lineNo: i + 1, focus: 0 }));
}

// ───────────────────────────── npm & patch explanations ─────────────────────────────

/** npm's bin-target normalisation: path.join('/', p) with the leading slash removed. */
function cleanBinPath(p: string): string {
  return posix.join('/', p.replace(/\\/g, '/')).slice(1);
}

/** Package-relative paths npm treats as bin targets (`bin`, or every file under `directories.bin`). */
export function binTargets(m: PackageManifest, files: Iterable<string>): Set<string> {
  const out = new Set<string>();
  const bin: unknown = m.bin;
  if (typeof bin === 'string') {
    out.add(cleanBinPath(bin));
  } else if (bin && typeof bin === 'object' && !Array.isArray(bin)) {
    for (const target of Object.values(bin as Record<string, unknown>)) {
      if (typeof target === 'string') out.add(cleanBinPath(target));
    }
  } else {
    const dirs: unknown = m['directories'];
    const binDir = dirs && typeof dirs === 'object' ? (dirs as Record<string, unknown>)['bin'] : undefined;
    if (typeof binDir === 'string') {
      const prefix = cleanBinPath(binDir).replace(/\/?$/, '/');
      for (const f of files) if (f.startsWith(prefix)) out.add(f);
    }
  }
  return out;
}

/**
 * What npm's bin-links `fixBin` writes for a bin target: when the first 2 KiB
 * start with a hashbang line ending in CRLF, the file is decoded as UTF-8 and
 * that first CRLF becomes LF. Returns undefined when npm would not touch it.
 */
export function npmBinShebangFix(canonical: Buffer): Buffer | undefined {
  const head = Buffer.alloc(2048);
  canonical.copy(head, 0, 0, 2048);
  if (head[0] !== 0x23 || head[1] !== 0x21 || !/^#![^\n]+\r\n/.test(head.toString())) return undefined;
  return Buffer.from(canonical.toString('utf8').replace(/^(#![^\n]+)\r\n/, '$1\n'), 'utf8');
}

function tryApply(source: string, patch: PackagePatch): string | false {
  try {
    return applyPatch(source, patch.patch);
  } catch {
    return false;
  }
}

/**
 * The patch-package patches that turn `canonical` (undefined: a file the patch
 * creates) into exactly `disk`: one patch alone, or all of them in file order.
 */
export function explainByPatch(
  canonical: Buffer | undefined,
  disk: Buffer,
  patches: readonly PackagePatch[],
): PackagePatch[] | undefined {
  const candidates = patches
    .filter((p) => (canonical === undefined ? p.creates : !p.creates && !p.deletes))
    .sort((a, b) => (a.patchFile < b.patchFile ? -1 : a.patchFile > b.patchFile ? 1 : 0));
  if (candidates.length === 0) return undefined;
  const source = canonical === undefined ? '' : canonical.toString('utf8');
  for (const p of candidates) {
    const result = tryApply(source, p);
    if (result !== false && Buffer.from(result, 'utf8').equals(disk)) return [p];
  }
  if (candidates.length > 1) {
    let acc: string | false = source;
    for (const p of candidates) {
      acc = tryApply(acc, p);
      if (acc === false) break;
    }
    if (acc !== false && Buffer.from(acc, 'utf8').equals(disk)) return candidates;
  }
  return undefined;
}

/** Patches for one file of the patient. */
export function patchesFor(ctx: ExamContext, file: string): PackagePatch[] {
  return ctx.patches.filter((p) => p.file === file);
}

/** Display name of the patch files, relative to the project root when possible. */
export function patchNames(ctx: ExamContext, patches: readonly PackagePatch[]): string {
  const root = ctx.root.replace(/\\/g, '/').replace(/\/?$/, '/');
  return patches
    .map((p) => {
      const f = p.patchFile.replace(/\\/g, '/');
      return f.startsWith(root) ? f.slice(root.length) : f;
    })
    .join(', ');
}

// ───────────────────────────── bodies ─────────────────────────────

export function sha512Hex(data: Buffer): string {
  return createHash('sha512').update(data).digest('hex');
}

export function shortHash(hex: string): string {
  return `${hex.slice(0, 16)}…`;
}

export function parseManifest(buf: Buffer | undefined): PackageManifest {
  if (!buf) return {};
  try {
    const parsed: unknown = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as PackageManifest) : {};
  } catch {
    return {};
  }
}

export function sortedKeys<K extends string>(map: Map<K, unknown> | Set<K>): K[] {
  return [...map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Does this package-relative path sit inside a (bundled) node_modules directory? */
export function isNestedModulePath(file: string): boolean {
  return file.startsWith('node_modules/') || file.includes('/node_modules/');
}

/**
 * The installed fingerprint of a true-body file. InstalledBody.files excludes
 * nested node_modules/, so bundled files are hashed from `installed.read()`.
 */
export function installedFingerprint(patient: Patient, file: string): FileFingerprint | undefined {
  const installed = patient.installed;
  if (!installed) return undefined;
  const known = installed.files.get(file);
  if (known || !isNestedModulePath(file)) return known;
  const bytes = installed.read(file);
  return bytes ? { sha512: sha512Hex(bytes), size: bytes.length } : undefined;
}

/** Ids of the packages a patient is nested in, outermost first. */
export function ancestorIds(id: string): string[] {
  const out: string[] = [];
  for (let i = id.indexOf('/node_modules/'); i !== -1; i = id.indexOf('/node_modules/', i + 1)) out.push(id.slice(0, i));
  return out;
}

function subBody(parent: Body, prefix: string, patient: Patient): Body {
  const files = new Map<string, FileFingerprint>();
  for (const file of sortedKeys(parent.files)) {
    const fp = parent.files.get(file);
    if (fp && file.startsWith(prefix)) files.set(file.slice(prefix.length), fp);
  }
  const manifest = parseManifest(parent.read(`${prefix}package.json`));
  return {
    name: typeof manifest.name === 'string' ? manifest.name : patient.name,
    version: typeof manifest.version === 'string' ? manifest.version : patient.version,
    integrity: parent.integrity,
    source: parent.source,
    files,
    manifest,
    read: (file) => parent.read(prefix + file),
    notes: parent.notes,
  };
}

export interface TrueBody {
  body?: Body;
  /** Id of the package whose tarball carries this bundled dependency. */
  bundledIn?: string;
  /** Why a bundled dependency has no true body. */
  missing?: string;
}

/**
 * The true body to examine. A dependency bundled inside another package's
 * tarball (`inBundle` without its own integrity) was never downloaded on its
 * own: its true body is the matching subtree of the bundling package's
 * tarball, never the registry copy of the same name@version (which may
 * legitimately differ). Packages bundled by the project root keep their own
 * integrity and use `ctx.body`.
 */
export async function trueBodyOf(ctx: ExamContext): Promise<TrueBody> {
  const ledger = ctx.patient.ledger;
  if (!ledger?.inBundle || ledger.integrity) return ctx.body ? { body: ctx.body } : {};
  for (const ancestor of ancestorIds(ctx.patient.id)) {
    let parent: Body | undefined;
    try {
      parent = await ctx.bodyOf(ancestor);
    } catch {
      parent = undefined;
    }
    if (!parent) continue;
    const prefix = `${ctx.patient.id.slice(ancestor.length + 1)}/`;
    if (![...parent.files.keys()].some((f) => f.startsWith(prefix))) continue;
    return { body: subBody(parent, prefix, ctx.patient), bundledIn: ancestor };
  }
  return { missing: 'bundled inside a parent package whose true body is unavailable' };
}

/**
 * Notes that say an npm cache entry failed verification (reanimate.ts writes
 * NOTE_CACHE_POISONED, "npm cache entry failed integrity", or says the entry
 * "exists but failed verification"). A download that merely failed does not count.
 */
export function cachePoisonNotes(notes: readonly string[]): string[] {
  return notes.filter((n) => /poison/i.test(n) || (/\bcache\b/i.test(n) && /\bfail(?:ed|s)?\s+(?:integrity|verification)\b/i.test(n)));
}

// ───────────────────────────── findings & reports ─────────────────────────────

export const SUMMARY_MAX = 60;

export function plural(n: number, noun: string, many = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : many}`;
}

/** ≤ 60 characters, one line, no trailing period. */
export function fitSummary(text: string): string {
  let s = text.replace(/\s+/g, ' ').trim();
  // A loop, not /\.+$/: an anchored quantifier is quadratic on a long run of dots (DG-SEC-09).
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 0x2e) end--;
  s = s.slice(0, end);
  if (s.length > SUMMARY_MAX) s = `${s.slice(0, SUMMARY_MAX - 1).trimEnd()}…`;
  return s;
}

/** A summary built from a finding: file-first messages shorten the path before the rest. */
export function summaryOf(f: Finding): string {
  if (f.file !== undefined) {
    const shown = printable(f.file);
    if (f.message.startsWith(`${shown} `) && f.message.length > SUMMARY_MAX) {
      const rest = f.message.slice(shown.length + 1);
      const base = posix.basename(shown);
      if (base !== shown) return fitSummary(`…/${base} ${rest}`);
    }
  }
  return fitSummary(f.message);
}

/** Up to `max` paths, one per line, then "… and N more". */
export function pathList(paths: readonly string[], max = 10): string {
  const shown = paths.slice(0, max).map(printable);
  if (paths.length > max) shown.push(`… and ${paths.length - max} more`);
  return shown.join('\n');
}

/** Build a finding; severity comes from the catalogue unless a documented downgrade applies. */
export function finding(
  organ: ExaminerId,
  code: FindingCode,
  message: string,
  extra: { file?: string; detail?: string; severity?: Severity } = {},
): Finding {
  const f: Finding = { organ, severity: extra.severity ?? severityOf(code), code, message };
  if (extra.file !== undefined) f.file = extra.file;
  if (extra.detail !== undefined && extra.detail !== '') f.detail = extra.detail;
  return f;
}

export function bySeverity(findings: readonly Finding[], severity: Severity): Finding[] {
  return findings.filter((f) => f.severity === severity);
}

/** What an organ's examination produces; the wrapper turns it into a voted, sorted report. */
export interface Examination {
  /** Did the organ actually examine the patient (alive) rather than abstain? */
  examined: boolean;
  summary: string;
  findings: Finding[];
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/**
 * Define an organ. The examination is wrapped so it never throws: an
 * unexpected error becomes an ORGAN_ERROR (warn) finding and an abstain.
 * Findings are sorted and the vote always comes from `voteFrom`.
 */
export function defineExaminer(organ: ExaminerId, title: string, run: (ctx: ExamContext) => Promise<Examination>): Examiner {
  return {
    organ,
    title,
    async examine(ctx: ExamContext): Promise<OrganReport> {
      let result: Examination;
      try {
        result = await run(ctx);
      } catch (err) {
        const text = printable(errorText(err));
        result = {
          examined: false,
          summary: `examiner failed: ${text}`,
          findings: [finding(organ, 'ORGAN_ERROR', `${title} failed and abstains: ${text}`, { detail: err instanceof Error ? err.stack : undefined })],
        };
      }
      const findings = sortFindings(result.findings);
      return { organ, vote: voteFrom(findings, result.examined), summary: fitSummary(result.summary), findings };
    },
  };
}
