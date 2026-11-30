import { defineExaminer, finding, printable } from '../crew/shared.js';
import type { Examiner, Finding, Ledger, LedgerEntry, Patient } from '../types.js';
import { isNetworkError, proxyHint } from '../registry.js';
import { VERSION } from '../version.js';

/**
 * The advisories consultant (.kiro/specs/post-mortem, Requirement 3):
 * `--advisories` looks every examined name@version up in the OSV database
 * (https://osv.dev) and condemns a release that a malware advisory (an id
 * that starts with MAL-) names.
 *
 * This is the one thing the crew cannot see: a release that was malicious
 * as published matches its own hash, its signature and its provenance. The
 * lookup is opt-in because it sends the project's dependency names and
 * versions to a third party (nothing else: no file, path or lockfile).
 */

export const OSV_API = 'https://api.osv.dev';
/** OSV's documented limit of queries per /v1/querybatch request. */
const BATCH_SIZE = 1000;
const TIMEOUT_MS = 30_000;
const RETRIES = 2;
const MAX_RESPONSE_BYTES = 32 * 1024 ** 2;
const USER_AGENT = `dependency-guard/${VERSION} (+https://github.com/Philotheephilix/kiroween)`;

export class AdvisoryError extends Error {
  override name = 'AdvisoryError';
}

export interface MalwareAdvisory {
  id: string;
  /** One line from the advisory, when it could be read. */
  summary?: string;
}

export interface AdvisoryClient {
  /** Looks many name@version pairs up in as few requests as possible. Throws AdvisoryError when OSV cannot be reached. */
  prefetch(pairs: Iterable<readonly [string, string]>): Promise<void>;
  /** Malware advisories naming name@version (memoised; fetched alone when not prefetched). */
  malware(name: string, version: string): Promise<MalwareAdvisory[]>;
  /** Distinct name@version pairs looked up so far. */
  readonly checked: number;
}

export interface AdvisoryClientOptions {
  /** OSV API root (default $DEPGUARD_OSV_URL or https://api.osv.dev): a mirror, or a test server. */
  url?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  // Not unref'd: the scan awaits this back-off, and an unref'd timer would let the process exit mid-retry.
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The body as text, read chunk by chunk and refused once it passes MAX_RESPONSE_BYTES (a missing content-length is no way round the cap). */
async function readCapped(response: Response, url: string): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new AdvisoryError(`${url} answered with more than ${MAX_RESPONSE_BYTES} bytes; refused`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function defaultOsvUrl(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['DEPGUARD_OSV_URL'];
  return configured !== undefined && /^https?:\/\/\S+$/i.test(configured) ? configured : OSV_API;
}

/** A malware advisory id: OSV's MAL- prefix (OpenSSF malicious-packages and the databases that alias it). */
export function isMalwareId(id: string): boolean {
  return /^MAL-\d{4}-\d+$/.test(id);
}

export function createAdvisoryClient(opts: AdvisoryClientOptions = {}): AdvisoryClient {
  const root = (opts.url ?? defaultOsvUrl()).replace(/\/+$/, '');
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const ids = new Map<string, Promise<string[]>>();
  const summaries = new Map<string, Promise<string | undefined>>();

  const request = async (pathname: string, body?: unknown): Promise<unknown> => {
    const url = `${root}${pathname}`;
    let last: unknown;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (attempt > 0) await sleep(500 * 2 ** (attempt - 1));
      try {
        const init: RequestInit = {
          method: body === undefined ? 'GET' : 'POST',
          headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        };
        if (body !== undefined) init.body = JSON.stringify(body);
        const response = await fetchImpl(url, init);
        if (response.status === 429 || response.status >= 500) {
          await response.body?.cancel().catch(() => {});
          last = new Error(`HTTP ${response.status}`);
          continue;
        }
        if (response.status === 404) {
          await response.body?.cancel().catch(() => {});
          return undefined;
        }
        if (response.status < 200 || response.status > 299) {
          await response.body?.cancel().catch(() => {});
          throw new AdvisoryError(`${url} answered HTTP ${response.status}`);
        }
        const declared = Number(response.headers.get('content-length') ?? '0');
        if (declared > MAX_RESPONSE_BYTES) throw new AdvisoryError(`${url} answered with ${declared} bytes; refused`);
        const text = await readCapped(response, url);
        try {
          return JSON.parse(text) as unknown;
        } catch {
          // A proxy's HTML page or a cut answer may be passing: retried like a busy server.
          last = new AdvisoryError(`${url} answered with something that is not JSON`);
          continue;
        }
      } catch (error) {
        if (error instanceof AdvisoryError) throw error;
        last = error;
      }
    }
    if (last instanceof AdvisoryError) throw last;
    const reason = last instanceof Error ? (last.cause instanceof Error ? last.cause.message : last.message) : String(last);
    throw new AdvisoryError(`could not reach the OSV advisory database at ${root}: ${reason}${isNetworkError(last) ? proxyHint() : ''}`);
  };

  const key = (name: string, version: string): string => JSON.stringify([name, version]);

  /** One querybatch round trip for up to BATCH_SIZE pairs; resolves the memo of each. */
  const batch = async (pairs: readonly (readonly [string, string])[]): Promise<void> => {
    const pending = pairs.map(([name, version]) => {
      let resolve!: (v: string[]) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<string[]>((res, rej) => ((resolve = res), (reject = rej)));
      promise.catch(() => {});
      ids.set(key(name, version), promise);
      return { resolve, reject };
    });
    try {
      const answer = await request('/v1/querybatch', { queries: pairs.map(([name, version]) => ({ package: { name, ecosystem: 'npm' }, version })) });
      const results = isRecord(answer) && Array.isArray(answer['results']) ? answer['results'] : undefined;
      if (!results || results.length !== pairs.length) throw new AdvisoryError('the OSV advisory database answered querybatch with an unexpected shape');
      results.forEach((result, i) => {
        const vulns = isRecord(result) && Array.isArray(result['vulns']) ? result['vulns'] : [];
        const found = vulns.map((v) => (isRecord(v) && typeof v['id'] === 'string' ? v['id'] : '')).filter((id) => id !== '');
        pending[i]?.resolve(found);
      });
    } catch (error) {
      pairs.forEach(([name, version]) => ids.delete(key(name, version)));
      pending.forEach((p) => p.reject(error));
      throw error;
    }
  };

  const summary = (id: string): Promise<string | undefined> => {
    let memo = summaries.get(id);
    if (!memo) {
      memo = request(`/v1/vulns/${encodeURIComponent(id)}`)
        .then((vuln) => {
          if (!isRecord(vuln)) return undefined;
          const text = typeof vuln['summary'] === 'string' && vuln['summary'] !== '' ? vuln['summary'] : typeof vuln['details'] === 'string' ? vuln['details'] : undefined;
          return text?.split('\n').find((line) => line.trim() !== '')?.trim().slice(0, 300);
        })
        .catch(() => undefined);
      summaries.set(id, memo);
    }
    return memo;
  };

  return {
    async prefetch(pairs) {
      const fresh = new Map<string, readonly [string, string]>();
      for (const [name, version] of pairs) {
        if (name === '' || version === '' || ids.has(key(name, version))) continue;
        fresh.set(key(name, version), [name, version]);
      }
      const list = [...fresh.values()];
      for (let i = 0; i < list.length; i += BATCH_SIZE) await batch(list.slice(i, i + BATCH_SIZE));
    },
    async malware(name, version) {
      if (!ids.has(key(name, version))) await batch([[name, version]]);
      const found = (await ids.get(key(name, version))) ?? [];
      const malicious = [...new Set(found.filter(isMalwareId))].sort();
      return Promise.all(
        malicious.map(async (id) => {
          const text = await summary(id);
          return text === undefined ? { id } : { id, summary: text };
        }),
      );
    },
    get checked() {
      return ids.size;
    },
  };
}

/**
 * Registries whose packages OSV knows. A package resolved anywhere else (a
 * company registry) is never looked up, so its name never leaves the machine.
 */
const PUBLIC_REGISTRIES = ['registry.npmjs.org', 'registry.yarnpkg.com'];

/** `scheme://host[:port]/path/`, lowercased up to the path, with a closing slash: the form a URL prefix is compared in. */
function prefixForm(url: URL): string {
  return `${url.protocol}//${url.host}${url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`}`;
}

/**
 * The public registries, plus the mirrors of it that DEPGUARD_ADVISORY_REGISTRIES names (comma-separated).
 * An entry is a host (`npm.example` for the default port, `nexus.example:8443` for another), which counts every https URL on it, or a URL
 * prefix (`https://nexus.example/repository/npm-proxy/`), which counts only the URLs under it: on a server
 * that also hosts private repositories, name the proxy repository's prefix, never the bare host.
 */
export function publicRegistryHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const extra: string[] = [];
  for (const raw of (env['DEPGUARD_ADVISORY_REGISTRIES'] ?? '').split(',')) {
    const entry = raw.trim();
    if (entry === '') continue;
    if (entry.includes('://')) {
      try {
        const url = new URL(entry);
        if (url.protocol === 'https:' || url.protocol === 'http:') extra.push(prefixForm(url));
      } catch {
        // Not a URL: matches nothing.
      }
    } else {
      // host or host:port, normalised as a URL would (lowercase, the default :443 dropped).
      try {
        const url = new URL(`https://${entry.replace(/\/+$/, '')}`);
        if (url.pathname === '/' && url.username === '' && url.search === '') extra.push(url.host);
      } catch {
        // Not a host: matches nothing.
      }
    }
  }
  return new Set([...PUBLIC_REGISTRIES, ...extra]);
}

/** Resolved from the public npm registry or a named mirror (or with no resolved URL, as npm writes for it in some lockfiles). */
export function isPublicRegistry(resolved: string | undefined, hosts: ReadonlySet<string> = publicRegistryHosts()): boolean {
  if (resolved === undefined) return true;
  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    return false;
  }
  const form = prefixForm(url);
  for (const entry of hosts) {
    if (entry.includes('://') ? form.startsWith(entry) : url.protocol === 'https:' && url.host === entry) return true;
  }
  return false;
}

/** The lockfile key of the package that holds this one in its node_modules, if any. */
function parentPath(key: string): string | undefined {
  const at = key.lastIndexOf('/node_modules/');
  return at < 0 ? undefined : key.slice(0, at);
}

/**
 * Ledger entries whose names may be sent: installed under a node_modules folder (never a
 * workspace or file: folder of the project itself), from the public registry; a bundled
 * entry, which records no URL, only when the package that bundles it is public too.
 */
export function publicLedgerPaths(ledger: Ledger, hosts: ReadonlySet<string> = publicRegistryHosts()): Set<string> {
  const byPath = new Map(ledger.entries.map((e) => [e.path, e]));
  const memo = new Map<string, boolean>();
  const isPublic = (e: LedgerEntry): boolean => {
    const known = memo.get(e.path);
    if (known !== undefined) return known;
    memo.set(e.path, false);
    let answer = false;
    if (!e.link && e.version !== '' && isInstalledPath(e.path)) {
      if (e.resolved !== undefined) answer = isPublicRegistry(e.resolved, hosts);
      else if (!e.inBundle) answer = true;
      else {
        const parent = byPath.get(parentPath(e.path) ?? '');
        answer = parent !== undefined && isPublic(parent);
      }
    }
    memo.set(e.path, answer);
    return answer;
  };
  return new Set(ledger.entries.filter(isPublic).map((e) => e.path));
}

/** What `--advisories` may send: the public ledger entries, every ledger path, and the registries counted as public. */
export interface AdvisoryScope {
  publicPaths: ReadonlySet<string>;
  ledgerPaths: ReadonlySet<string>;
  hosts: ReadonlySet<string>;
}

export function advisoryScope(ledger: Ledger, hosts: ReadonlySet<string> = publicRegistryHosts()): AdvisoryScope {
  return { publicPaths: publicLedgerPaths(ledger, hosts), ledgerPaths: new Set(ledger.entries.map((e) => e.path)), hosts };
}

/**
 * Whether a stray (on disk, not in the lockfile) may be looked up by the identity it claims: not when it sits in
 * the folder of an installed package that is private. Otherwise yes, top-level or in a workspace's node_modules:
 * a package dropped beside the lockfile is exactly what the lookup is for. (Its own package.json is never asked:
 * whoever wrote it chose what it says.)
 */
function straySendable(patient: Patient, scope: AdvisoryScope): boolean {
  for (let parent = parentPath(patient.id); parent !== undefined && isInstalledPath(parent); parent = parentPath(parent)) {
    if (scope.ledgerPaths.has(parent)) return scope.publicPaths.has(parent);
  }
  return true;
}

/** A path under a node_modules folder (an installed package), not one of the project's own workspace folders. */
function isInstalledPath(key: string): boolean {
  return key.startsWith('node_modules/') || key.includes('/node_modules/');
}

/** Public-registry packages of a ledger, as name@version pairs worth looking up. */
export function ledgerPairs(ledger: Ledger, paths: ReadonlySet<string> = publicLedgerPaths(ledger)): [string, string][] {
  return ledger.entries.filter((e) => paths.has(e.path)).map((e) => [e.name, e.version]);
}

/** The identities a patient may be: the one examined, and the one its package.json claims when it differs. */
function identities(p: Patient): [string, string][] {
  const out: [string, string][] = [[p.name, p.version]];
  const name = p.installed?.manifest?.name;
  const version = p.installed?.manifest?.version;
  if (typeof name === 'string' && typeof version === 'string' && name !== '' && version !== '' && (name !== p.name || version !== p.version)) out.push([name, version]);
  return out.filter(([n, v]) => n !== '' && v !== '');
}

export interface AdvisoryTally {
  /** Patients condemned by an advisory. */
  flagged: Set<string>;
  /** Lookups that failed mid-scan ("name@version: why"); the CLI refuses the scan when any did. */
  failures: string[];
  /** Patients not looked up because they do not come from the public registry. */
  skipped: Set<string>;
  /** Ledger patients that were looked up, and those skipped (strays aside): none looked up, some skipped, is a gate that checked nothing. */
  lookedUp: Set<string>;
  ledgerSkipped: Set<string>;
  /** Strays looked up by the identity they claim. */
  straysLookedUp: Set<string>;
}

export function emptyTally(): AdvisoryTally {
  return { flagged: new Set(), failures: [], skipped: new Set(), lookedUp: new Set(), ledgerSkipped: new Set(), straysLookedUp: new Set() };
}

/** Whether a gate that was asked for checked nothing that counts: none of the lockfile when some of it was skipped, or nothing at all. */
export function lookedNothingUp(tally: AdvisoryTally): boolean {
  if (tally.lookedUp.size > 0) return false;
  return tally.ledgerSkipped.size > 0 || (tally.straysLookedUp.size === 0 && tally.skipped.size > 0);
}

/**
 * Hosts the lockfile resolves from on a port other than the one a bare DEPGUARD_ADVISORY_REGISTRIES entry
 * means (443): `npm.example` named, `npm.example:8443` used. Worth one line, since those packages are skipped.
 */
export function unnamedPorts(ledger: Ledger, hosts: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const e of ledger.entries) {
    if (e.resolved === undefined) continue;
    try {
      const url = new URL(e.resolved);
      if (url.protocol === 'https:' && url.port !== '' && hosts.has(url.hostname) && !hosts.has(url.host)) out.add(url.host);
    } catch {
      // Not a URL.
    }
  }
  return [...out].sort();
}

/**
 * The consultant behind `--advisories`. A ledger entry is looked up when `scope.publicPaths` holds it; a stray
 * by the identity it claims (its name is sent), unless it sits in a private package's folder.
 */
export function advisoryExaminer(client: AdvisoryClient, scope: AdvisoryScope, tally: AdvisoryTally = emptyTally()): Examiner {
  const { flagged, failures, skipped, lookedUp, ledgerSkipped, straysLookedUp } = tally;
  return defineExaminer('advisories', 'Advisories', async ({ patient }) => {
    if (patient.anomaly) return { examined: false, summary: 'not a package; nothing to look up', findings: [] };
    if (patient.ledger ? !scope.publicPaths.has(patient.ledger.path) : !straySendable(patient, scope)) {
      skipped.add(patient.id);
      if (patient.ledger) ledgerSkipped.add(patient.id);
      return { examined: false, summary: 'not from the public npm registry; not looked up', findings: [] };
    }
    const pairs = identities(patient);
    if (pairs.length === 0) return { examined: false, summary: 'no version to look up', findings: [] };
    (patient.ledger ? lookedUp : straysLookedUp).add(patient.id);
    const findings: Finding[] = [];
    for (const [name, version] of pairs) {
      let advisories: MalwareAdvisory[];
      try {
        advisories = await client.malware(name, version);
      } catch (error) {
        // Recorded for the caller, which must not pass the scan; the organ abstains (ORGAN_ERROR) meanwhile.
        if (error instanceof AdvisoryError) failures.push(`${printable(`${name}@${version}`)}: ${error.message}`);
        throw error;
      }
      for (const advisory of advisories) {
        const who = printable(`${name}@${version}`);
        const detail = [advisory.summary ? printable(advisory.summary) : undefined, `https://osv.dev/vulnerability/${advisory.id}`].filter((l): l is string => l !== undefined).join('\n');
        findings.push(finding('advisories', 'KNOWN_MALWARE', `${who} is a known malicious release (${advisory.id})`, { detail }));
      }
    }
    if (findings.length === 0) return { examined: true, summary: 'no malware advisory names this release (OSV)', findings };
    flagged.add(patient.id);
    const first = findings[0]?.message.match(/\((MAL-[^)]+)\)$/)?.[1] ?? 'MAL';
    return { examined: true, summary: `known malicious release (${first}${findings.length > 1 ? ` +${findings.length - 1}` : ''})`, findings };
  });
}
