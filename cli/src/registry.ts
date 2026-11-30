import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { RegistryClient, RegistryKey, VersionManifest } from './types.js';
import { USER_AGENT } from './version.js';

/**
 * The registry client: version manifests, signing keys, attestations and
 * tarballs over global fetch. JSON requests are memoised by URL; tarball
 * downloads are shared only while in flight (callers own the bytes), at most
 * `maxConcurrent` are in flight, and 5xx / 429 / network failures are retried
 * with exponential backoff. HTTP 404 on a JSON endpoint yields undefined.
 *
 * What it will fetch (DG-SEC-08, DG-SEC-11):
 *  - tarballs and attestations only from the configured registry's origin
 *    (scheme, host, port); manifests and keys are built from it anyway;
 *  - redirects are followed by hand (at most 10) and every hop is re-checked:
 *    http(s) only, and never a loopback, link-local or private address unless
 *    the configured registry itself is one (a local test registry);
 *  - response bodies are streamed with a byte cap (JSON 64 MiB, tarballs
 *    512 MiB), refused early on Content-Length, and never retried.
 */

export const NPM_REGISTRY = 'https://registry.npmjs.org';

/** A non-2xx HTTP response that is not reported as undefined. */
export class RegistryHttpError extends Error {
  override name = 'RegistryHttpError';
  readonly status: number;
  readonly url: string;
  constructor(status: number, url: string) {
    super(`GET ${url} answered HTTP ${status}`);
    this.status = status;
    this.url = url;
  }
}

/** Raised for a request that retrying cannot fix: a refused URL, an oversized body, a redirect loop. */
export class RegistryRefusal extends Error {
  override name = 'RegistryRefusal';
}

/** Default cap on a JSON response (manifests, keys, attestations). */
export const MAX_JSON_BYTES = 64 * 1024 ** 2;
/**
 * Default cap on a full packument (GET {registry}/{name}, read only for its
 * `time` map). The largest are ~30 MB today (next: 32 MB, typescript: 16 MB).
 */
export const MAX_PACKUMENT_BYTES = 128 * 1024 ** 2;
/** Default cap on a downloaded (compressed) tarball. The largest real ones are under 100 MB. */
export const MAX_TARBALL_BYTES = 512 * 1024 ** 2;
const MAX_REDIRECTS = 10;

/** A loop, not /\/+$/: that regex is quadratic on a long run of slashes (DG-SEC-09). */
function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 0x2f) end--;
  return url.slice(0, end);
}

const NETWORK_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);

/** A request that got no HTTP answer at all: DNS, connect, reset or timeout (fetch wraps the cause). */
export function isNetworkError(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e instanceof Error && depth < 4; e = e.cause, depth++) {
    const code = (e as NodeJS.ErrnoException).code;
    if ((code !== undefined && NETWORK_CODES.has(code)) || e.name === 'TimeoutError' || e.name === 'ConnectTimeoutError') return true;
  }
  return false;
}

/**
 * A hint for a request that never got an answer: Node's fetch ignores a proxy set in the
 * environment unless NODE_USE_ENV_PROXY=1 (Node.js 22.21 or newer), so behind one every lookup fails.
 */
export function proxyHint(env: NodeJS.ProcessEnv = process.env): string {
  const name = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'].find((n) => env[n]);
  return name !== undefined && env['NODE_USE_ENV_PROXY'] !== '1' ? ` (a proxy is set in ${name}, but Node.js only uses it with NODE_USE_ENV_PROXY=1, on 22.21 or newer)` : '';
}

/** `npm_config_registry`, else https://registry.npmjs.org; never a trailing slash. */
export function defaultRegistry(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.npm_config_registry || env.NPM_CONFIG_REGISTRY;
  return stripTrailingSlashes(configured || NPM_REGISTRY);
}

function splitScope(name: string): { scope?: string; base: string } {
  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    if (slash > 0) return { scope: name.slice(1, slash), base: name.slice(slash + 1) };
  }
  return { base: name };
}

/** Registry path segment for a package: "@s/b" → "@s%2fb", "x" → "x". */
export function encodeName(name: string): string {
  const { scope, base } = splitScope(name);
  return scope === undefined ? encodeURIComponent(base) : `@${encodeURIComponent(scope)}%2f${encodeURIComponent(base)}`;
}

/** Canonical tarball URL: {registry}/{name}/-/{base}-{version}.tgz */
export function tarballUrl(registry: string, name: string, version: string): string {
  const { scope, base } = splitScope(name);
  const encodedName = scope === undefined ? encodeURIComponent(base) : `@${encodeURIComponent(scope)}/${encodeURIComponent(base)}`;
  return `${stripTrailingSlashes(registry)}/${encodedName}/-/${encodeURIComponent(base)}-${encodeURIComponent(version)}.tgz`;
}

export interface RegistryClientOptions {
  registry?: string;
  fetch?: typeof fetch;
  /** Requests in flight at once (default 12). */
  maxConcurrent?: number;
  /** Retries after the first attempt for 5xx / 429 / network errors (default 2). */
  retries?: number;
  /** Per-attempt timeout, body included (default 60 s). */
  timeoutMs?: number;
  /** First backoff delay; doubles per retry (default 500 ms). */
  retryDelayMs?: number;
  /** Largest JSON response read (default MAX_JSON_BYTES, 64 MiB). */
  maxJsonBytes?: number;
  /** Largest tarball response read (default MAX_TARBALL_BYTES, 512 MiB). */
  maxTarballBytes?: number;
  /** Largest full packument read by publishTime (default MAX_PACKUMENT_BYTES, 128 MiB). */
  maxPackumentBytes?: number;
}

interface Answer {
  status: number;
  body: Buffer;
  retryAfter: string | null;
}

/** Hands a freed slot straight to the next waiter, so the limit is never exceeded. */
function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertHttpUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) throw new RegistryRefusal(`refusing to fetch a non-http(s) URL: ${url}`);
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** Loopback, link-local, private, shared, reserved and multicast ranges: never fetched on a lockfile's or a server's say-so. */
const INTERNAL = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  INTERNAL.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 127], // :: and ::1
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  INTERNAL.addSubnet(network, prefix, 'ipv6');
}

/** BlockList also matches IPv4-mapped IPv6 addresses (::ffff:7f00:1) against the IPv4 ranges. */
function isInternalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return INTERNAL.check(address, 'ipv4');
  if (family === 6) return INTERNAL.check(address, 'ipv6');
  return false;
}

/** True for a host that is, or resolves to, an internal address. A name that does not resolve is left to fetch. */
export async function isInternalHost(hostname: string): Promise<boolean> {
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (isIP(bare)) return isInternalAddress(bare);
  const name = (bare.endsWith('.') ? bare.slice(0, -1) : bare).toLowerCase();
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  try {
    const addresses = await lookup(name, { all: true, verbatim: true });
    return addresses.some((a) => isInternalAddress(a.address));
  } catch {
    return false;
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Streams a response body, refusing more than `max` bytes (announced or sent). */
async function readCapped(response: Response, max: number, url: string): Promise<Buffer> {
  const announced = Number(response.headers.get('content-length') ?? NaN);
  if (Number.isFinite(announced) && announced > max) {
    await response.body?.cancel().catch(() => {});
    throw new RegistryRefusal(`GET ${url} announced ${announced} bytes, above the ${max}-byte limit; nothing was read`);
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new RegistryRefusal(`GET ${url} sent more than ${max} bytes; the response was abandoned`);
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(chunks, total);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createRegistryClient(opts: RegistryClientOptions = {}): RegistryClient {
  const registryUrl = stripTrailingSlashes(opts.registry ?? defaultRegistry());
  const registryOrigin = originOf(registryUrl);
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const retries = Math.max(0, opts.retries ?? 2);
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const retryDelayMs = opts.retryDelayMs ?? 500;
  const maxJsonBytes = opts.maxJsonBytes ?? MAX_JSON_BYTES;
  const maxTarballBytes = opts.maxTarballBytes ?? MAX_TARBALL_BYTES;
  const maxPackumentBytes = opts.maxPackumentBytes ?? MAX_PACKUMENT_BYTES;
  const limit = createLimiter(Math.max(1, opts.maxConcurrent ?? 12));

  /** A local registry (tests, Verdaccio on localhost) may redirect to internal hosts; a public one may not. */
  let registryInternal: Promise<boolean> | undefined;
  const internalAllowed = (): Promise<boolean> => {
    registryInternal ??= registryOrigin === undefined ? Promise.resolve(false) : isInternalHost(new URL(registryOrigin).hostname);
    return registryInternal;
  };

  /** The registry's own origin only: a lockfile or a manifest never chooses the host. */
  const assertRegistryOrigin = (url: string, what: string): void => {
    assertHttpUrl(url);
    const origin = originOf(url);
    if (origin === undefined || origin !== registryOrigin) {
      throw new RegistryRefusal(`refusing to fetch ${what} from ${origin ?? url}: only the configured registry ${registryOrigin ?? registryUrl} is asked`);
    }
  };

  /** Each redirect hop: http(s), and no internal address unless the registry itself is internal. */
  const checkHop = async (next: string, from: string): Promise<void> => {
    if (!/^https?:$/.test(new URL(next).protocol)) throw new RegistryRefusal(`${from} redirected to a non-http(s) URL: ${next}`);
    if (originOf(next) === registryOrigin) return;
    if ((await isInternalHost(new URL(next).hostname)) && !(await internalAllowed())) {
      throw new RegistryRefusal(`${from} redirected to an internal address (${new URL(next).host}); refused`);
    }
  };

  const once = async (url: string, accept: string, maxBytes: number): Promise<Answer | { error: unknown }> =>
    limit(async () => {
      try {
        const signal = AbortSignal.timeout(timeoutMs);
        let current = url;
        for (let hop = 0; ; hop++) {
          const response = await fetchImpl(current, { headers: { 'user-agent': USER_AGENT, accept }, signal, redirect: 'manual' });
          const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null;
          if (location !== null) {
            await response.body?.cancel().catch(() => {});
            if (hop >= MAX_REDIRECTS) throw new RegistryRefusal(`GET ${url} redirected more than ${MAX_REDIRECTS} times`);
            const next = new URL(location, current).href;
            await checkHop(next, current);
            current = next;
            continue;
          }
          const ok = response.status >= 200 && response.status <= 299;
          if (!ok) await response.body?.cancel().catch(() => {});
          const body = ok ? await readCapped(response, maxBytes, current) : Buffer.alloc(0);
          return { status: response.status, body, retryAfter: response.headers.get('retry-after') };
        }
      } catch (error) {
        return { error };
      }
    });

  const get = async (url: string, accept: string, maxBytes: number): Promise<Answer> => {
    for (let attempt = 0; ; attempt++) {
      const answer = await once(url, accept, maxBytes);
      if ('error' in answer && answer.error instanceof RegistryRefusal) throw answer.error;
      const retryable = 'error' in answer || answer.status === 429 || answer.status >= 500;
      if (retryable && attempt < retries) {
        const hinted = 'error' in answer ? NaN : Number(answer.retryAfter);
        await sleep(Number.isFinite(hinted) && hinted >= 0 ? Math.min(hinted * 1000, 10_000) : retryDelayMs * 2 ** attempt);
        continue;
      }
      if ('error' in answer) {
        const reason = answer.error instanceof Error ? answer.error.message : String(answer.error);
        throw new Error(`GET ${url} failed: ${reason}`, { cause: answer.error });
      }
      return answer;
    }
  };

  /** JSON GET; undefined on 404; throws on other non-2xx and on invalid JSON. */
  const getJson = async (url: string, maxBytes = maxJsonBytes): Promise<unknown> => {
    const answer = await get(url, 'application/json', maxBytes);
    if (answer.status === 404) return undefined;
    if (answer.status < 200 || answer.status > 299) throw new RegistryHttpError(answer.status, url);
    try {
      return JSON.parse(answer.body.toString('utf8')) as unknown;
    } catch {
      throw new Error(`GET ${url} did not return JSON`);
    }
  };

  const memo = new Map<string, Promise<unknown>>();
  const memoised = <T>(key: string, load: () => Promise<T>): Promise<T> => {
    let pending = memo.get(key) as Promise<T> | undefined;
    if (!pending) {
      pending = load();
      memo.set(key, pending);
    }
    return pending;
  };
  /** Tarballs: concurrent callers share one download, but nothing is kept afterwards. */
  const inFlight = new Map<string, Promise<Buffer>>();
  const shared = (key: string, load: () => Promise<Buffer>): Promise<Buffer> => {
    let pending = inFlight.get(key);
    if (!pending) {
      pending = load().finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    return pending;
  };

  return {
    registryUrl,

    versionManifest(name, version) {
      const url = `${registryUrl}/${encodeName(name)}/${encodeURIComponent(version)}`;
      return memoised(`json ${url}`, async () => {
        const json = await getJson(url);
        if (!isRecord(json)) return undefined;
        // The endpoint also resolves dist-tags; only the exact identity counts.
        if (json.name !== name || json.version !== version) return undefined;
        return { ...json, dist: isRecord(json.dist) ? json.dist : {} } as VersionManifest;
      });
    },

    keys() {
      const url = `${registryUrl}/-/npm/v1/keys`;
      return memoised(`json ${url}`, async () => {
        const json = await getJson(url);
        if (!isRecord(json) || !Array.isArray(json.keys)) return [];
        const keys: RegistryKey[] = [];
        for (const key of json.keys as unknown[]) {
          if (!isRecord(key) || typeof key.keyid !== 'string' || typeof key.key !== 'string') continue;
          keys.push({
            keyid: key.keyid,
            key: key.key,
            keytype: typeof key.keytype === 'string' ? key.keytype : '',
            scheme: typeof key.scheme === 'string' ? key.scheme : '',
            expires: typeof key.expires === 'string' ? key.expires : null,
          });
        }
        return keys;
      });
    },

    publishTime(name, version) {
      // The full packument: the abbreviated one (application/vnd.npm.install-v1+json) has no `time`.
      const url = `${registryUrl}/${encodeName(name)}`;
      const times = memoised(`time ${url}`, async () => {
        const json = await getJson(url, maxPackumentBytes);
        const time = isRecord(json) && isRecord(json.time) ? json.time : {};
        // Keep only the time map, never the (possibly 30 MB) packument.
        const map = new Map<string, string>();
        for (const [key, value] of Object.entries(time)) if (typeof value === 'string') map.set(key, value);
        return map;
      });
      return times.then((map) => map.get(version));
    },

    attestations(url) {
      return memoised(`json ${url}`, async () => {
        assertRegistryOrigin(url, 'attestations');
        return getJson(url);
      });
    },

    tarball(url) {
      return shared(url, async () => {
        assertRegistryOrigin(url, 'a tarball');
        const answer = await get(url, '*/*', maxTarballBytes);
        if (answer.status < 200 || answer.status > 299) throw new RegistryHttpError(answer.status, url);
        return answer.body;
      });
    },
  };
}
