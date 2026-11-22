import { describe, expect, it } from 'vitest';
import { createRegistryClient, defaultRegistry, encodeName, RegistryHttpError, tarballUrl } from '../src/registry.js';
import { USER_AGENT } from '../src/version.js';

const live = process.env.DEPGUARD_OFFLINE_TESTS === '1' ? describe.skip : describe;

interface Call {
  url: string;
  headers: Record<string, string>;
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;

/** A fetch double: replies from a per-URL script (last reply repeats), recording every call. */
function fakeFetch(script: Record<string, Reply[]>, options: { delayMs?: number } = {}) {
  const calls: Call[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      const replies = script[url] ?? [{ status: 404 }];
      const reply = replies.length > 1 ? replies.shift() : replies[0];
      if (!reply) throw new Error('no reply scripted');
      if (reply instanceof Error) throw reply;
      const body = Buffer.isBuffer(reply.body) ? reply.body : reply.body === undefined ? '' : JSON.stringify(reply.body);
      return new Response(body, { status: reply.status, headers: reply.headers });
    } finally {
      inFlight--;
    }
  }) as typeof globalThis.fetch;
  return { fetch, calls, maxInFlight: () => maxInFlight };
}

const REG = 'https://reg.example';
const manifest = { name: 'is-odd', version: '3.0.1', dist: { integrity: 'sha512-x', tarball: `${REG}/is-odd/-/is-odd-3.0.1.tgz` } };

describe('URL helpers', () => {
  it('encodes scoped names the way npm does', () => {
    expect(encodeName('is-odd')).toBe('is-odd');
    expect(encodeName('@types/node')).toBe('@types%2fnode');
    expect(encodeName('weird/name')).toBe('weird%2Fname');
  });

  it('builds canonical tarball URLs', () => {
    expect(tarballUrl('https://registry.npmjs.org/', 'is-odd', '3.0.1')).toBe('https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz');
    expect(tarballUrl('https://registry.npmjs.org', '@types/node', '22.1.0')).toBe('https://registry.npmjs.org/@types/node/-/node-22.1.0.tgz');
  });

  it('honours npm_config_registry and strips trailing slashes', () => {
    expect(defaultRegistry({})).toBe('https://registry.npmjs.org');
    expect(defaultRegistry({ npm_config_registry: 'https://mirror.example/npm/' })).toBe('https://mirror.example/npm');
    expect(defaultRegistry({ NPM_CONFIG_REGISTRY: 'https://upper.example' })).toBe('https://upper.example');
  });
});

describe('createRegistryClient', () => {
  it('fetches version manifests with our User-Agent and memoises by URL', async () => {
    const fake = fakeFetch({ [`${REG}/is-odd/3.0.1`]: [{ status: 200, body: manifest }] });
    const client = createRegistryClient({ registry: `${REG}/`, fetch: fake.fetch });
    expect(client.registryUrl).toBe(REG);
    const [a, b] = await Promise.all([client.versionManifest('is-odd', '3.0.1'), client.versionManifest('is-odd', '3.0.1')]);
    expect(a).toEqual(manifest);
    expect(b).toBe(a);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.headers['user-agent']).toBe(USER_AGENT);
    expect(fake.calls[0]?.headers.accept).toBe('application/json');
  });

  it('requests scoped manifests with an escaped slash', async () => {
    const scoped = { name: '@s/b', version: '1.0.0', dist: {} };
    const fake = fakeFetch({ [`${REG}/@s%2fb/1.0.0`]: [{ status: 200, body: scoped }] });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch });
    expect(await client.versionManifest('@s/b', '1.0.0')).toEqual(scoped);
  });

  it('returns undefined on 404 and when the registry answers for another identity (dist-tags)', async () => {
    const fake = fakeFetch({
      [`${REG}/is-odd/latest`]: [{ status: 200, body: manifest }],
      [`${REG}/is-odd/9.9.9`]: [{ status: 404 }],
    });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch });
    expect(await client.versionManifest('is-odd', '9.9.9')).toBeUndefined();
    expect(await client.versionManifest('is-odd', 'latest')).toBeUndefined();
  });

  it('retries 5xx, 429 and network errors, then succeeds', async () => {
    const fake = fakeFetch({
      [`${REG}/is-odd/3.0.1`]: [{ status: 503 }, { status: 429, headers: { 'retry-after': '0' } }, { status: 200, body: manifest }],
      [`${REG}/-/npm/v1/keys`]: [new TypeError('fetch failed'), { status: 200, body: { keys: [] } }],
    });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch, retryDelayMs: 1 });
    expect(await client.versionManifest('is-odd', '3.0.1')).toEqual(manifest);
    expect(await client.keys()).toEqual([]);
    expect(fake.calls).toHaveLength(5);
  });

  it('gives up after the configured retries and throws', async () => {
    const fake = fakeFetch({ [`${REG}/is-odd/3.0.1`]: [new TypeError('getaddrinfo ENOTFOUND')] });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch, retries: 2, retryDelayMs: 1 });
    await expect(client.versionManifest('is-odd', '3.0.1')).rejects.toThrow(/ENOTFOUND/);
    expect(fake.calls).toHaveLength(3);
  });

  it('does not retry other 4xx answers', async () => {
    const fake = fakeFetch({ [`${REG}/is-odd/3.0.1`]: [{ status: 403 }] });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch, retryDelayMs: 1 });
    await expect(client.versionManifest('is-odd', '3.0.1')).rejects.toBeInstanceOf(RegistryHttpError);
    expect(fake.calls).toHaveLength(1);
  });

  it('limits requests in flight', async () => {
    const script: Record<string, Reply[]> = {};
    for (let i = 0; i < 9; i++) script[`${REG}/t${i}.tgz`] = [{ status: 200, body: Buffer.from(`t${i}`) }];
    const fake = fakeFetch(script, { delayMs: 15 });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch, maxConcurrent: 2 });
    const bodies = await Promise.all(Object.keys(script).map((url) => client.tarball(url)));
    expect(bodies.map(String)).toEqual(Object.keys(script).map((_, i) => `t${i}`));
    expect(fake.maxInFlight()).toBe(2);
  });

  it('returns tarball bytes and throws RegistryHttpError (with status) on failure', async () => {
    const fake = fakeFetch({ [`${REG}/ok.tgz`]: [{ status: 200, body: Buffer.from([1, 2, 3]) }], [`${REG}/gone.tgz`]: [{ status: 404 }] });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch });
    expect(await client.tarball(`${REG}/ok.tgz`)).toEqual(Buffer.from([1, 2, 3]));
    await expect(client.tarball(`${REG}/gone.tgz`)).rejects.toMatchObject({ status: 404 });
    await expect(client.tarball('file:///etc/passwd')).rejects.toThrow(/non-http/);
    expect(fake.calls.map((c) => c.url)).toEqual([`${REG}/ok.tgz`, `${REG}/gone.tgz`]);
  });

  it('normalises signing keys and attestation lookups', async () => {
    const key = { keyid: 'SHA256:abc', keytype: 'ecdsa-sha2-nistp256', scheme: 'ecdsa-sha2-nistp256', key: 'MFk=', expires: null };
    const fake = fakeFetch({
      [`${REG}/-/npm/v1/keys`]: [{ status: 200, body: { keys: [key, { keyid: 1 }, 'junk'] } }],
      [`${REG}/-/npm/v1/attestations/a@1`]: [{ status: 200, body: { attestations: [] } }],
    });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch });
    expect(await client.keys()).toEqual([key]);
    expect(await client.attestations(`${REG}/-/npm/v1/attestations/a@1`)).toEqual({ attestations: [] });
    expect(await client.attestations(`${REG}/-/npm/v1/attestations/missing@1`)).toBeUndefined();
  });

  it('returns no keys from a registry without a keys endpoint', async () => {
    const client = createRegistryClient({ registry: REG, fetch: fakeFetch({}).fetch });
    expect(await client.keys()).toEqual([]);
  });

  it('times out a stuck request', async () => {
    const stuck = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))) as typeof fetch;
    const client = createRegistryClient({ registry: REG, fetch: stuck, timeoutMs: 20, retries: 0 });
    await expect(client.tarball(`${REG}/slow.tgz`)).rejects.toThrow(/failed/);
  });
});

live('registry.npmjs.org (live)', () => {
  const client = createRegistryClient({ registry: 'https://registry.npmjs.org' });

  it('serves a real version manifest with integrity and a signature', async () => {
    const m = await client.versionManifest('is-odd', '3.0.1');
    expect(m?.dist.integrity).toBe('sha512-CQpnWPrDwmP1+SMHXZhtLtJv90yiyVfluGsX5iNCVkrhQtU3TQHsUWPG9wkdk9Lgd5yNpAg9jQEo90CBaXgWMA==');
    expect(m?.dist.shasum).toBe('65101baf3727d728b66fa62f50cda7f2d3989601');
    expect(m?.dist.signatures?.[0]?.keyid).toMatch(/^SHA256:/);
    expect(await client.versionManifest('is-odd', '0.0.0-does-not-exist')).toBeUndefined();
  });

  it('serves a scoped manifest and the signing keys', async () => {
    const m = await client.versionManifest('@types/node', '22.0.0');
    expect(m?.name).toBe('@types/node');
    const keys = await client.keys();
    expect(keys.length).toBeGreaterThan(0);
    expect(keys[0]?.keyid).toMatch(/^SHA256:/);
  });
});
