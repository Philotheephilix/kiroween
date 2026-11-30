import path from 'node:path';
import { readManifest } from './disk.js';
import type { CensusEntry } from './disk.js';
import { insideRoot, isSafeLockKey, nameFromPath } from './lockfile.js';
import { locateBundle } from './reanimate.js';
import type { Ledger, LedgerEntry, PackageManifest, Patient, PatientAnomaly } from './types.js';

/**
 * Census → patients. Every entry of every node_modules tree Node can resolve
 * from is accounted for (Requirement 1.1 of .kiro/specs/cli-and-ci, Req 4 of
 * autopsy-crew):
 *  - a package folder (ledger-recorded or stray), or a ledger folder that lost
 *    its package.json, is a patient examined by the whole crew;
 *  - anything else Node could load (a loose file, an unlisted folder, a link
 *    the ledger does not vouch for, a .bin entry that is not a link to a bin
 *    the target package declares) is an anomaly patient graph-drift condemns;
 *  - npm's linked install strategy is followed lexically: a link into
 *    node_modules/.store/<name>@<version>-<hash>/node_modules/<name> is how npm
 *    installed the package; the store entry is the patient (once), and every
 *    link to it is checked against the ledger name (and dependents' aliases).
 * Links are read, never followed. Pure apart from reading package.json files
 * (for .bin mappings and store aliases) without following links.
 */

export interface CensusPlan {
  /** Every patient on disk (examined or not), sorted by id. */
  patients: Patient[];
  /** Ledger paths that are on disk in some form (package, anomaly, valid link, or a linked-strategy store entry). */
  present: Set<string>;
  /** Link id → id of the patient Node reaches through it (npm's linked-strategy store links). */
  links: Map<string, string>;
  /** Valid links to a folder outside node_modules (a workspace, a file: directory): Node stops there when it resolves a name. */
  folderLinks: Set<string>;
}

const STORE = 'node_modules/.store/';

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function absoluteOf(root: string, id: string): string {
  return path.join(root, ...id.split('/'));
}

/** `target` relative to `base` as POSIX, or undefined when it is `base` itself or outside it. */
function relativeInside(base: string, target: string): string | undefined {
  const rel = path.relative(base, target);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join('/');
}

function isRemote(resolved: string | undefined): boolean {
  return resolved === undefined || /^https?:\/\//i.test(resolved);
}

/**
 * A link entry npm could not have written: npm records a link (`link: true`)
 * with a relative `resolved` folder and nothing else; a registry tarball URL or
 * an integrity on it is a forgery that would hide a registry package.
 */
export function isForgedLink(entry: LedgerEntry): boolean {
  return entry.link === true && (entry.integrity !== undefined || (entry.resolved !== undefined && /^https?:\/\//i.test(entry.resolved)));
}

function identity(entry: LedgerEntry): string {
  return `${entry.name}@${entry.version}`;
}

// ───────────────────────────── npm's linked strategy (.store) ─────────────────────────────

export interface StoreKey {
  /** "<name>@<version>-<hash>" (scoped: "@s/<n>@<version>-<hash>"). */
  key: string;
  name: string;
  version: string;
  /** Id of the store entry's node_modules folder. */
  tree: string;
  /** Id of the store entry's own package folder: `${tree}/${name}`. */
  own: string;
}

/** The store entry an id lies in ("node_modules/.store/<key>/node_modules/…"), if the key is one npm writes. */
export function storeKeyOf(id: string): StoreKey | undefined {
  if (!id.startsWith(STORE)) return undefined;
  const rest = id.slice(STORE.length).split('/');
  const keyLength = rest[0]?.startsWith('@') ? 2 : 1;
  if (rest[keyLength] !== 'node_modules') return undefined;
  const key = rest.slice(0, keyLength).join('/');
  // npm (arborist isolated-reifier getKey): `${packageName}@${version}-${base64url(shake256, 16 bytes)}`.
  const at = key.startsWith('@') ? key.indexOf('@', 1) : key.indexOf('@');
  if (at <= 0) return undefined;
  const match = /^(.+)-[A-Za-z0-9_-]{22}$/.exec(key.slice(at + 1));
  if (!match?.[1]) return undefined;
  const name = key.slice(0, at);
  const tree = `${STORE}${key}/node_modules`;
  return { key, name, version: match[1], tree, own: `${tree}/${name}` };
}

/** The package name an entry of a node_modules folder stands for: what follows its last node_modules segment. */
function entryName(id: string): string {
  return nameFromPath(id);
}

/** Display name of an anomaly: the path after its last node_modules segment ("is-number.js", ".bin/esbuild", "debug/node_modules"). */
export function anomalyName(id: string): string {
  const segments = id.split('/');
  for (let i = segments.length - 2; i >= 0; i--) {
    if (segments[i] === 'node_modules') return segments.slice(i + 1).join('/');
  }
  return id;
}

/** Does `manifest` declare `alias` as an npm alias of `name` ("npm:<name>@<range>")? */
function declaresAlias(manifest: PackageManifest | undefined, alias: string, name: string): boolean {
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
    const deps = manifest?.[field];
    if (!deps || typeof deps !== 'object') continue;
    const spec = (deps as Record<string, unknown>)[alias];
    if (typeof spec === 'string' && (spec === `npm:${name}` || spec.startsWith(`npm:${name}@`))) return true;
  }
  return false;
}

// ───────────────────────────── bins ─────────────────────────────

/**
 * The bins a manifest declares, normalised exactly like npm (npm-normalize-package-bin):
 * a string bin is named after the package (scope dropped); an array names each
 * file by its basename; keys are reduced to their basename and targets to a
 * relative path ("./cli.js" → "cli.js").
 */
export function declaredBins(manifest: PackageManifest): Map<string, string> {
  const out = new Map<string, string>();
  let bin: unknown = manifest.bin;
  if (typeof bin === 'string') {
    if (typeof manifest.name !== 'string' || manifest.name === '') return out;
    bin = { [manifest.name]: bin };
  } else if (Array.isArray(bin)) {
    bin = Object.fromEntries(bin.filter((k): k is string => typeof k === 'string').map((k) => [path.posix.basename(k), k]));
  }
  if (!bin || typeof bin !== 'object') return out;
  for (const [key, value] of Object.entries(bin as Record<string, unknown>)) {
    if (typeof value !== 'string') continue;
    const name = path.posix.join('/', path.posix.basename(key.replace(/\\|:/g, '/'))).slice(1);
    const target = path.posix.join('/', value.replace(/\\/g, '/')).slice(1);
    if (name !== '' && target !== '') out.set(name, target);
  }
  return out;
}

/** Does `manifest` map bin `name` to package-relative `file` (via "bin", or "directories.bin" when there is no "bin")? */
export function declaresBin(manifest: PackageManifest, name: string, file: string): boolean {
  const bins = declaredBins(manifest);
  if (bins.size > 0) return bins.get(name) === file;
  const directories = manifest['directories'];
  const dir = directories && typeof directories === 'object' ? (directories as Record<string, unknown>)['bin'] : undefined;
  if (typeof dir !== 'string') return false;
  const prefix = path.posix.join('/', dir.replace(/\\/g, '/')).slice(1);
  if (prefix === '' || !file.startsWith(`${prefix}/`)) return false;
  const inside = file.slice(prefix.length + 1).split('/');
  return inside.every((s) => s !== '' && !s.startsWith('.')) && inside[inside.length - 1] === name;
}

// ───────────────────────────── planning ─────────────────────────────

/**
 * Workspace folders and other non-node_modules ledger paths whose own node_modules Node resolves from.
 * Only keys that are plain POSIX paths inside the root (no "..", backslash or colon: DG-SEC-10).
 */
export function workspaceFolders(ledger: Ledger): string[] {
  const out: string[] = [];
  for (const entry of ledger.entries) {
    const key = entry.path;
    if (entry.link || key.startsWith('node_modules/') || key.includes('/node_modules/')) continue;
    if (key === '' || key.startsWith('/') || !isSafeLockKey(key) || !key.split('/').every((s) => s !== '' && s !== '.' && s !== '..')) continue;
    const folder = path.join(ledger.root, ...key.split('/'));
    if (folder === path.resolve(ledger.root) || !insideRoot(ledger.root, folder)) continue;
    out.push(key);
  }
  return out.sort(compareText);
}

/** The ledger entry recording exactly name@version, preferring a non-bundled one with an integrity, then the first path. */
function recordedIdentity(ledger: Ledger, name: string, version: string): LedgerEntry | undefined {
  const rank = (e: LedgerEntry): number => (e.integrity ? 0 : 2) + (e.inBundle ? 1 : 0);
  let found: LedgerEntry | undefined;
  for (const entry of ledger.entries) {
    if (entry.name !== name || entry.version !== version || entry.link) continue;
    if (!entry.path.startsWith('node_modules/') && !entry.path.includes('/node_modules/')) continue;
    if (!found || rank(entry) < rank(found) || (rank(entry) === rank(found) && compareText(entry.path, found.path) < 0)) found = entry;
  }
  return found;
}

/** Names the project root itself bundles (bundleDependencies: npm marks those top-level entries inBundle too). */
function rootBundles(root: string): (name: string) => boolean {
  const manifest = readManifest(root);
  const list = manifest?.['bundleDependencies'] ?? manifest?.['bundledDependencies'];
  if (list === true) return () => true;
  const names = new Set(Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string') : []);
  return (name) => names.has(name);
}

interface StoreLink {
  id: string;
  target: string;
  recorded?: LedgerEntry;
}

/** Ledger + census → every patient on disk, the ledger paths present, and the store links Node follows. */
export function planCensus(ledger: Ledger, census: readonly CensusEntry[]): CensusPlan {
  const root = ledger.root;
  const entries = new Map(ledger.entries.map((e) => [e.path, e]));
  const patients = new Map<string, Patient>();
  const present = new Set<string>();
  const links = new Map<string, string>();
  const folderLinks = new Set<string>();
  /** Package folder id → absolute folder whose package.json declares its bins (for .bin checks). */
  const packageDirs = new Map<string, string>();

  const flag = (id: string, anomaly: PatientAnomaly): void => {
    patients.set(id, { id, name: anomalyName(id), version: '', anomaly });
  };
  const recordedAt = (id: string): LedgerEntry | undefined => (id.startsWith(STORE) ? undefined : entries.get(id));

  // Folders the ledger's links point at (workspaces, file: directories), by absolute path.
  const linkTargets = new Map<string, LedgerEntry>();
  for (const e of ledger.entries) if (e.link && e.resolved !== undefined) linkTargets.set(path.resolve(root, e.resolved), e);

  // Store entries npm made: their own package folder, reached through real directories only.
  const storeOwn = new Set<string>();
  for (const c of census) if ((c.kind === 'package' || c.kind === 'directory') && storeKeyOf(c.id)?.own === c.id) storeOwn.add(c.id);

  // ── links ──
  const storeLinks: StoreLink[] = [];
  for (const c of census) {
    if (c.kind !== 'symlink') continue;
    const text = c.link ?? '';
    const target = path.resolve(path.dirname(absoluteOf(root, c.id)), text);
    const recorded = recordedAt(c.id);
    if (recorded) present.add(c.id);
    if (recorded?.link) {
      const expected = recorded.resolved === undefined ? undefined : path.resolve(root, recorded.resolved);
      if (expected !== undefined && target === expected) {
        packageDirs.set(c.id, expected);
        folderLinks.add(c.id);
        continue;
      }
      flag(c.id, { kind: 'retargeted-link', target: text, expected: recorded.resolved ?? '(the ledger records no target)' });
      continue;
    }
    const inStore = relativeInside(path.join(root, 'node_modules', '.store'), target);
    if (inStore !== undefined) {
      const targetId = `${STORE}${inStore}`;
      const key = storeKeyOf(targetId);
      if (!key || key.own !== targetId || !storeOwn.has(targetId)) {
        flag(c.id, { kind: 'unrecorded-link', target: text, ...(recorded ? { recorded: identity(recorded) } : {}), detail: 'it points into node_modules/.store, but not at a package folder npm made there' });
        continue;
      }
      const name = entryName(c.id);
      if (recorded && key.name !== recorded.name) {
        flag(c.id, { kind: 'retargeted-link', target: text, expected: `the store entry of ${identity(recorded)}`, recorded: identity(recorded), detail: `it links to the store entry of ${key.name}@${key.version}` });
        continue;
      }
      if (!recorded && name !== key.name && !declaresAlias(dependentManifest(root, c.id), name, key.name)) {
        flag(c.id, { kind: 'unrecorded-link', target: text, detail: `it links to the store entry of ${key.name}@${key.version}, which nothing here installs as ${name}` });
        continue;
      }
      links.set(c.id, targetId);
      packageDirs.set(c.id, absoluteOf(root, targetId));
      storeLinks.push({ id: c.id, target: targetId, ...(recorded ? { recorded } : {}) });
      continue;
    }
    const folder = linkTargets.get(target);
    if (folder && entryName(c.id) === folder.name) {
      // npm's linked strategy links a workspace into the node_modules of whatever depends on it.
      packageDirs.set(c.id, target);
      folderLinks.add(c.id);
      continue;
    }
    flag(c.id, { kind: 'unrecorded-link', target: text, ...(recorded ? { recorded: identity(recorded) } : {}) });
  }

  // ── which ledger entry each store entry stands for ──
  const assigned = new Map<string, LedgerEntry>();
  const viaLinks = (exact: boolean): void => {
    for (const link of storeLinks) {
      const key = storeKeyOf(link.target);
      if (!link.recorded || !key || assigned.has(link.target) || (link.recorded.version === key.version) !== exact) continue;
      assigned.set(link.target, link.recorded);
    }
  };
  viaLinks(true);
  for (const own of storeOwn) {
    const key = storeKeyOf(own);
    const entry = key && !assigned.has(own) ? recordedIdentity(ledger, key.name, key.version) : undefined;
    if (entry) assigned.set(own, entry);
  }
  viaLinks(false);

  // ── folders, files and folder links ──
  const bundledByRoot = rootBundles(root);
  for (const c of census) {
    if (c.kind === 'file' || c.kind === 'special') {
      const recorded = recordedAt(c.id);
      if (recorded) present.add(c.id);
      flag(c.id, { kind: 'loose-file', ...(recorded ? { recorded: identity(recorded) } : {}), ...(c.kind === 'special' ? { detail: 'a FIFO, socket or device' } : {}) });
      continue;
    }
    if (c.kind === 'folder-link') {
      flag(c.id, { kind: 'folder-link', target: c.link ?? '' });
      continue;
    }
    if (c.kind !== 'package' && c.kind !== 'directory') continue;

    let entry: LedgerEntry | undefined;
    const key = storeKeyOf(c.id);
    if (!key) entry = entries.get(c.id);
    else if (key.own === c.id) entry = assigned.get(c.id);
    else if (c.id.startsWith(`${key.own}/`)) {
      // Nested inside a store package (bundled dependencies): the ledger path below its entry.
      const base = assigned.get(key.own);
      entry = base ? entries.get(`${base.path}${c.id.slice(key.own.length)}`) : undefined;
    }

    if (!entry && c.kind === 'directory' && key?.own !== c.id) {
      flag(c.id, { kind: 'unlisted-directory', detail: `it holds ${(c.holds ?? []).slice(0, 5).join(', ')}${(c.holds?.length ?? 0) > 5 ? ', …' : ''}` });
      continue;
    }
    packageDirs.set(c.id, absoluteOf(root, c.id));
    if (!entry) {
      patients.set(c.id, key?.own === c.id ? { id: c.id, name: key.name, version: key.version } : { id: c.id, name: nameFromPath(c.id), version: '' });
      continue;
    }
    present.add(entry.path);
    const patient: Patient = { id: c.id, name: entry.name, version: entry.version, ledger: entry };
    if (isForgedLink(entry)) {
      // A real folder where the ledger records an impossible link: examine the registry package it is.
      const { link: _forged, ...plain } = entry;
      patient.ledger = plain;
      patient.forgedLink = true;
    }
    if (entry.inBundle && !entry.integrity && isRemote(entry.resolved) && !locateBundle(entry.path, (p) => entries.get(p))) {
      const topLevel = !entry.path.slice('node_modules/'.length).includes('/node_modules/') && entry.path.startsWith('node_modules/');
      if (!(topLevel && bundledByRoot(entry.name))) {
        const { inBundle: _dropped, ...plain } = entry;
        patient.ledger = plain;
        patient.forgedBundle = true;
      }
    }
    patients.set(c.id, patient);
  }

  // ── node_modules/.bin ──
  for (const c of census) {
    if (c.kind !== 'bin') continue;
    const at = c.id.lastIndexOf('/.bin/');
    const folderId = c.id.slice(0, at);
    const binName = c.id.slice(at + '/.bin/'.length);
    if (c.link === undefined) {
      flag(c.id, { kind: 'bin-hijack', detail: `it is a ${c.what === 'special' ? 'FIFO, socket or device' : (c.what ?? 'file')}, not a link to a package's bin` });
      continue;
    }
    const folderAbsolute = absoluteOf(root, folderId);
    const target = path.resolve(path.join(folderAbsolute, '.bin'), c.link);
    const rel = relativeInside(folderAbsolute, target);
    const segments = rel?.split('/') ?? [];
    const first = segments[0] ?? '';
    const nameLength = first.startsWith('@') ? 2 : 1;
    if (rel === undefined || first.startsWith('.') || segments.length <= nameLength) {
      flag(c.id, { kind: 'bin-hijack', target: c.link, detail: `it points ${rel === undefined ? `outside ${folderId}` : `at ${folderId}/${rel}, which is no file inside a package folder`}` });
      continue;
    }
    const pkgName = segments.slice(0, nameLength).join('/');
    const file = segments.slice(nameLength).join('/');
    const pkgId = `${folderId}/${pkgName}`;
    const dir = packageDirs.get(pkgId);
    if (dir === undefined) {
      // Dangling: nothing is installed there (an anomaly there is condemned on its own), so nothing runs.
      if (patients.get(pkgId)?.anomaly) flag(c.id, { kind: 'bin-hijack', target: c.link, detail: `${pkgId} is not a package folder npm made` });
      continue;
    }
    const manifest = readManifest(dir);
    if (manifest && declaresBin(manifest, binName, file)) continue;
    const declared = manifest ? declaredBins(manifest).get(binName) : undefined;
    flag(c.id, {
      kind: 'bin-hijack',
      target: c.link,
      expected: declared === undefined ? `nothing: ${pkgName} declares no "${binName}" bin` : `${pkgName}/${declared}`,
      detail: manifest ? `${pkgName}'s package.json does not map "${binName}" to ${file}` : `${pkgName}'s package.json is missing or unreadable, so nothing declares this bin`,
    });
  }

  // Linked strategy: the ledger keeps npm's hoisted paths; an entry is present when its exact name@version is in the store.
  if (storeOwn.size > 0) {
    const stored = new Set<string>();
    for (const own of storeOwn) {
      const key = storeKeyOf(own);
      if (key) stored.add(`${key.name}@${key.version}`);
    }
    for (const e of ledger.entries) if (!e.link && stored.has(identity(e))) present.add(e.path);
  }

  return { patients: [...patients.values()].sort((a, b) => compareText(a.id, b.id)), present, links, folderLinks };
}

/** The manifest of whatever depends on the packages in the node_modules folder holding `linkId`. */
function dependentManifest(root: string, linkId: string): PackageManifest | undefined {
  const key = storeKeyOf(linkId);
  if (key && linkId.startsWith(`${key.tree}/`)) return readManifest(absoluteOf(root, key.own));
  const at = linkId.lastIndexOf('/node_modules/');
  const owner = at < 0 ? '' : linkId.slice(0, at);
  return readManifest(owner === '' ? root : absoluteOf(root, owner));
}
