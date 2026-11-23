import type { RegistryClient, RegistryKey, VersionManifest } from './types.js';
import { USER_AGENT } from './version.js';

/**
 * The registry client: version manifests, signing keys, attestations and
 * tarballs over global fetch. JSON requests are memoised by URL; tarball
 * downloads are shared only while in flight (callers own the bytes), at most
 * `maxConcurrent` are in flight, and 5xx / 429 / network failures are retried
 * with exponential backoff. HTTP 404 on a JSON endpoint yields undefined.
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

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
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
  if (!/^https?:\/\//i.test(url)) throw new Error(`refusing to fetch a non-http(s) URL: ${url}`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createRegistryClient(opts: RegistryClientOptions = {}): RegistryClient {
  const registryUrl = stripTrailingSlashes(opts.registry ?? defaultRegistry());
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const retries = Math.max(0, opts.retries ?? 2);
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const retryDelayMs = opts.retryDelayMs ?? 500;
  const limit = createLimiter(Math.max(1, opts.maxConcurrent ?? 12));

  const once = async (url: string, accept: string): Promise<Answer | { error: unknown }> =>
    limit(async () => {
      try {
        const response = await fetchImpl(url, {
          headers: { 'user-agent': USER_AGENT, accept },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const body = Buffer.from(await response.arrayBuffer());
        return { status: response.status, body, retryAfter: response.headers.get('retry-after') };
      } catch (error) {
        return { error };
      }
    });

  const get = async (url: string, accept: string): Promise<Answer> => {
    for (let attempt = 0; ; attempt++) {
      const answer = await once(url, accept);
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
  const getJson = async (url: string): Promise<unknown> => {
    const answer = await get(url, 'application/json');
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

    attestations(url) {
      return memoised(`json ${url}`, async () => {
        assertHttpUrl(url);
        return getJson(url);
      });
    },

    tarball(url) {
      return shared(url, async () => {
        assertHttpUrl(url);
        const answer = await get(url, '*/*');
        if (answer.status < 200 || answer.status > 299) throw new RegistryHttpError(answer.status, url);
        return answer.body;
      });
    },
  };
}
