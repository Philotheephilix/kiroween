import { describe, expect, it } from 'vitest';
import { createRegistryClient, defaultRegistry, encodeName, isInternalHost, isNetworkError, proxyHint, RegistryHttpError, RegistryRefusal, tarballUrl } from '../src/registry.js';
import { USER_AGENT } from '../src/version.js';

const live = process.env.DEPGUARD_OFFLINE_TESTS === '1' ? describe.skip : describe;

interface Call {
  url: string;
  headers: Record<string, string>;
  redirect?: RequestInit['redirect'];
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;

/** A fetch double: replies from a per-URL script (last reply repeats), recording every call. */
function fakeFetch(script: Record<string, Reply[]>, options: { delayMs?: number } = {}) {
  const calls: Call[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()), redirect: init?.redirect });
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

  it('strips a long run of trailing slashes in linear time (DG-SEC-09)', () => {
    const started = performance.now();
    expect(defaultRegistry({ npm_config_registry: `https://m.example/${'/'.repeat(200_000)}` })).toBe('https://m.example');
    expect(tarballUrl(`https://m.example${'/'.repeat(200_000)}x${'/'.repeat(200_000)}`, 'a', '1.0.0')).toMatch(/x\/a\/-\/a-1\.0\.0\.tgz$/);
    expect(performance.now() - started).toBeLessThan(500);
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

  it('fetches tarballs and attestations from the registry origin only (DG-SEC-11)', async () => {
    const fake = fakeFetch({});
    const client = createRegistryClient({ registry: `${REG}/npm/`, fetch: fake.fetch });
    for (const url of ['http://127.0.0.1:9/admin/delete?all=1', 'http://169.254.169.254/latest/meta-data/', 'https://evil.example/x.tgz', 'http://reg.example/x.tgz', 'https://reg.example:8443/x.tgz']) {
      await expect(client.tarball(url)).rejects.toThrow(/only the configured registry https:\/\/reg\.example is asked/);
      await expect(client.attestations(url)).rejects.toBeInstanceOf(RegistryRefusal);
    }
    await expect(client.attestations('file:///etc/passwd')).rejects.toThrow(/non-http/);
    expect(fake.calls).toEqual([]);
  });

  it('follows redirects by hand and re-checks every hop', async () => {
    const fake = fakeFetch({
      [`${REG}/same.tgz`]: [{ status: 301, headers: { location: '/moved/same.tgz' } }],
      [`${REG}/moved/same.tgz`]: [{ status: 200, body: Buffer.from('same') }],
      [`${REG}/cdn.tgz`]: [{ status: 302, headers: { location: 'https://93.184.215.14/blob/cdn.tgz' } }],
      ['https://93.184.215.14/blob/cdn.tgz']: [{ status: 200, body: Buffer.from('cdn') }],
      [`${REG}/internal.tgz`]: [{ status: 302, headers: { location: 'http://127.0.0.1:8080/admin' } }],
      [`${REG}/metadata.tgz`]: [{ status: 307, headers: { location: 'http://[::ffff:169.254.169.254]/latest' } }],
      [`${REG}/localhost.tgz`]: [{ status: 308, headers: { location: 'http://localhost/x' } }],
      [`${REG}/file.tgz`]: [{ status: 302, headers: { location: 'file:///etc/passwd' } }],
      [`${REG}/loop.tgz`]: [{ status: 302, headers: { location: `${REG}/loop.tgz` } }],
    });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch, retryDelayMs: 1 });
    expect(String(await client.tarball(`${REG}/same.tgz`))).toBe('same');
    expect(String(await client.tarball(`${REG}/cdn.tgz`))).toBe('cdn');
    await expect(client.tarball(`${REG}/internal.tgz`)).rejects.toThrow(/redirected to an internal address \(127\.0\.0\.1:8080\)/);
    await expect(client.tarball(`${REG}/metadata.tgz`)).rejects.toThrow(/internal address/);
    await expect(client.tarball(`${REG}/localhost.tgz`)).rejects.toThrow(/internal address/);
    await expect(client.tarball(`${REG}/file.tgz`)).rejects.toThrow(/non-http/);
    await expect(client.tarball(`${REG}/loop.tgz`)).rejects.toThrow(/redirected more than 10 times/);
    const urls = fake.calls.map((c) => c.url);
    expect(urls.filter((u) => !u.startsWith(`${REG}/`) && !u.startsWith('https://93.184.215.14/'))).toEqual([]);
    expect(urls.filter((u) => u === `${REG}/loop.tgz`)).toHaveLength(11);
    expect(fake.calls.every((c) => c.redirect === 'manual')).toBe(true);
  });

  it('lets a registry on an internal address redirect to internal addresses (local test registries)', async () => {
    const local = 'http://127.0.0.1:4873';
    const fake = fakeFetch({
      [`${local}/a.tgz`]: [{ status: 302, headers: { location: 'http://localhost:4873/elsewhere/a.tgz' } }],
      ['http://localhost:4873/elsewhere/a.tgz']: [{ status: 200, body: Buffer.from('a') }],
    });
    const client = createRegistryClient({ registry: local, fetch: fake.fetch });
    expect(String(await client.tarball(`${local}/a.tgz`))).toBe('a');
  });

  it('caps response bodies, honours Content-Length early, and never retries an oversized answer (DG-SEC-08)', async () => {
    const fake = fakeFetch({
      [`${REG}/big.tgz`]: [{ status: 200, body: Buffer.alloc(2048) }],
      [`${REG}/announced.tgz`]: [{ status: 200, body: Buffer.alloc(10), headers: { 'content-length': '999999999' } }],
      [`${REG}/fits.tgz`]: [{ status: 200, body: Buffer.alloc(1024, 1) }],
      [`${REG}/is-odd/3.0.1`]: [{ status: 200, body: { ...manifest, pad: 'x'.repeat(600) } }],
    });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch, maxTarballBytes: 1024, maxJsonBytes: 512, retryDelayMs: 1 });
    await expect(client.tarball(`${REG}/big.tgz`)).rejects.toThrow(/sent more than 1024 bytes; the response was abandoned/);
    await expect(client.tarball(`${REG}/announced.tgz`)).rejects.toThrow(/announced 999999999 bytes, above the 1024-byte limit/);
    expect(await client.tarball(`${REG}/fits.tgz`)).toEqual(Buffer.alloc(1024, 1));
    await expect(client.versionManifest('is-odd', '3.0.1')).rejects.toBeInstanceOf(RegistryRefusal);
    expect(fake.calls.map((c) => c.url)).toEqual([`${REG}/big.tgz`, `${REG}/announced.tgz`, `${REG}/fits.tgz`, `${REG}/is-odd/3.0.1`]);
  });

  it('abandons an endless body as soon as it passes the cap', async () => {
    let cancelled = false;
    let sent = 0;
    const endless = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            sent += 64 * 1024;
            controller.enqueue(new Uint8Array(64 * 1024));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200 },
      )) as typeof fetch;
    const client = createRegistryClient({ registry: REG, fetch: endless, maxTarballBytes: 1024 * 1024 });
    await expect(client.tarball(`${REG}/endless.tgz`)).rejects.toThrow(/sent more than 1048576 bytes/);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(4 * 1024 * 1024);
  });

  it('knows internal hosts', async () => {
    for (const host of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '[::1]', '[::]', '[fe80::1]', '[fd00::1]', '[::ffff:7f00:1]', 'localhost', 'LOCALHOST.', 'api.localhost']) {
      expect(await isInternalHost(host), host).toBe(true);
    }
    for (const host of ['93.184.215.14', '8.8.8.8', '[2606:4700:4700::1111]', '[::ffff:808:808]']) {
      expect(await isInternalHost(host), host).toBe(false);
    }
  });

  it('reads publish times from the full packument, memoised per name, within its own cap', async () => {
    const packument = { name: '@s/b', time: { created: '2020-01-01T00:00:00.000Z', '1.0.0': '2021-02-03T04:05:06.789Z', '2.0.0': 42 }, versions: {} };
    const fake = fakeFetch({
      [`${REG}/@s%2fb`]: [{ status: 200, body: packument }],
      [`${REG}/gone`]: [{ status: 404 }],
      [`${REG}/huge`]: [{ status: 200, body: { time: { '1.0.0': 'x' }, pad: 'p'.repeat(2048) } }],
      [`${REG}/broken`]: [{ status: 500 }],
    });
    const client = createRegistryClient({ registry: REG, fetch: fake.fetch, maxPackumentBytes: 1024, retries: 0 });
    expect(client.publishTime).toBeDefined();
    const [a, b, missing] = await Promise.all([client.publishTime?.('@s/b', '1.0.0'), client.publishTime?.('@s/b', '1.0.0'), client.publishTime?.('@s/b', '9.9.9')]);
    expect(a).toBe('2021-02-03T04:05:06.789Z');
    expect(b).toBe(a);
    expect(missing).toBeUndefined();
    expect(await client.publishTime?.('@s/b', '2.0.0')).toBeUndefined();
    expect(await client.publishTime?.('gone', '1.0.0')).toBeUndefined();
    await expect(client.publishTime?.('huge', '1.0.0')).rejects.toThrow(/sent more than 1024 bytes/);
    await expect(client.publishTime?.('broken', '1.0.0')).rejects.toBeInstanceOf(RegistryHttpError);
    expect(fake.calls.filter((c) => c.url === `${REG}/@s%2fb`)).toHaveLength(1);
    expect(fake.calls[0]?.headers.accept).toBe('application/json');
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
    expect(await client.publishTime?.('is-odd', '3.0.1')).toMatch(/^20\d\d-\d\d-\d\dT/);
  });

  it('serves a scoped manifest and the signing keys', async () => {
    const m = await client.versionManifest('@types/node', '22.0.0');
    expect(m?.name).toBe('@types/node');
    const keys = await client.keys();
    expect(keys.length).toBeGreaterThan(0);
    expect(keys[0]?.keyid).toMatch(/^SHA256:/);
  });
});

describe('proxyHint', () => {
  it('names NODE_USE_ENV_PROXY only when a proxy is set and Node would ignore it', () => {
    expect(proxyHint({})).toBe('');
    expect(proxyHint({ HTTPS_PROXY: 'http://proxy:3128' })).toContain('NODE_USE_ENV_PROXY=1');
    expect(proxyHint({ https_proxy: 'http://proxy:3128' })).toContain('NODE_USE_ENV_PROXY=1');
    expect(proxyHint({ HTTPS_PROXY: 'http://proxy:3128', NODE_USE_ENV_PROXY: '1' })).toBe('');
  });

  it('names the variable that is actually set', () => {
    expect(proxyHint({ https_proxy: 'http://proxy:3128' })).toContain('a proxy is set in https_proxy');
    expect(proxyHint({ HTTP_PROXY: 'http://proxy:3128' })).toContain('a proxy is set in HTTP_PROXY');
  });
});

describe('isNetworkError', () => {
  it('finds a network code anywhere in the cause chain, and nothing else', () => {
    const dns = Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' });
    expect(isNetworkError(new TypeError('fetch failed', { cause: dns }))).toBe(true);
    expect(isNetworkError(new TypeError('fetch failed', { cause: new TypeError('wrapped', { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) }) }))).toBe(true);
    expect(isNetworkError(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))).toBe(true);
    expect(isNetworkError(new Error('HTTP 503'))).toBe(false);
    expect(isNetworkError(new SyntaxError('Unexpected token < in JSON'))).toBe(false);
    expect(isNetworkError(undefined)).toBe(false);
  });
});
