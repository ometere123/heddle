import { beforeEach, describe, expect, it } from 'vitest';
import worker, { proxy, rateLimited, resetRateLimit, upstreams, validateRpc } from '../src/index';

const rpc = (method: string, params: unknown[] = []) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
beforeEach(() => resetRateLimit());

describe('validateRpc', () => {
  it('accepts allowlisted read methods', () => {
    for (const m of ['getBalance', 'getAccountInfo', 'getSlot', 'getLatestBlockhash']) expect(validateRpc(rpc(m)).ok).toBe(true);
  });
  it('rejects sendTransaction and anything unlisted', () => {
    for (const m of ['sendTransaction', 'requestAirdrop', 'getProgramAccounts', 'signTransaction']) {
      const r = validateRpc(rpc(m));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.status).toBe(403);
    }
  });
  it('rejects batches, bad JSON, bad version, oversize, wrong encodings', () => {
    expect(validateRpc('[]').ok).toBe(false);
    expect(validateRpc('{').ok).toBe(false);
    expect(validateRpc(JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'getSlot' })).ok).toBe(false);
    expect(validateRpc(' '.repeat(40_000)).ok).toBe(false);
    expect(validateRpc(rpc('simulateTransaction', ['AAAA', { encoding: 'base58' }])).ok).toBe(false);
    expect(validateRpc(rpc('getMultipleAccounts', [new Array(101).fill('x')])).ok).toBe(false);
  });
});

describe('upstream chain', () => {
  it('orders helius, orbitflare, public and omits missing keys', () => {
    expect(upstreams({ HELIUS_API_KEY: 'a', ORBITFLARE_API_KEY: 'b' }).map((u) => u.name)).toEqual(['helius', 'orbitflare', 'public']);
    expect(upstreams({}).map((u) => u.name)).toEqual(['public']);
  });
  it('falls through failing providers to the next', async () => {
    const calls: string[] = [];
    const f = (async (u: string) => {
      calls.push(u);
      if (calls.length === 1) return new Response('x', { status: 429 });
      if (calls.length === 2) throw new Error('timeout');
      return new Response('{"result":1}', { status: 200 });
    }) as unknown as typeof fetch;
    const out = await proxy(rpc('getSlot'), { HELIUS_API_KEY: 'a', ORBITFLARE_API_KEY: 'b' }, f);
    expect(out?.upstream).toBe('public');
    expect(calls).toHaveLength(3);
  });
  it('returns null when everything fails', async () => {
    const f = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    expect(await proxy(rpc('getSlot'), {}, f)).toBeNull();
  });
});

describe('rate limit + routes', () => {
  it('limits per IP', () => {
    for (let i = 0; i < 60; i++) expect(rateLimited('1.1.1.1', 1000)).toBe(false);
    expect(rateLimited('1.1.1.1', 1000)).toBe(true);
    expect(rateLimited('2.2.2.2', 1000)).toBe(false);
  });
  it('health reports booleans only, never key values', async () => {
    const res = await worker.fetch(new Request('https://x/v1/health'), { HELIUS_API_KEY: 'SECRET-VALUE' });
    const text = await res.text();
    expect(text).not.toContain('SECRET-VALUE');
    expect(JSON.parse(text).providers).toEqual({ helius: true, orbitflare: false, public: true });
  });
  it('rejects disallowed method over HTTP and unknown paths', async () => {
    const bad = await worker.fetch(new Request('https://x/v1/rpc', { method: 'POST', body: rpc('sendTransaction', ['x']) }), {});
    expect(bad.status).toBe(403);
    expect((await worker.fetch(new Request('https://x/nope'), {})).status).toBe(404);
  });
});
