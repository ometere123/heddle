import { describe, expect, it } from 'vitest';
import { buildPortfolio } from '../lib/portfolio/build.ts';
import { corsHeaders, RateLimiter, TtlCache } from '../lib/portfolio/guard.ts';
import { rpcChain } from '../lib/portfolio/fetch.ts';
import { isSolanaAddress } from '../lib/base58.ts';
import { PortfolioResponse } from '../lib/live-contract.ts';

const market = { symbol: 'SOL', assetId: 0, status: 'active', baseLotsDecimals: 2, tickSizeInQuoteLotsPerBaseLot: 100, atomsPerLot: 10_000_000n, phoenixSlot: 100 };
const spot = { rpc: 'public' as const, slot: 100, solLamports: 10_000_000_000n, wsolAtoms: 0n, usdcAtoms: 5n };
const sub = (lots: bigint, extra = {}) => ({ index: 0, solPerpLots: lots, otherPositions: [], restingOrders: 0, spotCollateralSymbols: [], isolatedLike: false, ...extra });
const now = new Date('2026-12-08T00:00:00Z');

describe('buildPortfolio', () => {
  it('computes exposure and matched quantity from integers', () => {
    const b = buildPortfolio('x', spot, market, { slot: 101, accountState: 'warm', subaccounts: [sub(-400n)] }, now);
    const e = b.phoenix!.subaccounts![0]!.exposure!;
    expect(e).toMatchObject({ perp_atoms: '-4000000000', net_atoms: '6000000000', matched_atoms: '4000000000', unmatched_spot_atoms: '6000000000' });
    expect(b.phoenix!.subaccounts![0]!.eligible).toBe(true);
    expect(PortfolioResponse.safeParse(JSON.parse(JSON.stringify(b))).success).toBe(true);
  });
  it('never turns unavailable data into zero', () => {
    const b = buildPortfolio('x', null, null, null, now);
    expect(b.spot).toEqual({ sol_lamports: null, wsol_atoms: null, usdc_atoms: null });
    expect(b.phoenix).toBeNull();
    expect(b.market).toBeNull();
    expect(b.warnings.length).toBeGreaterThanOrEqual(3);
    const half = buildPortfolio('x', spot, null, { slot: 1, accountState: null, subaccounts: [sub(-1n)] }, now);
    expect(half.phoenix!.subaccounts![0]!.exposure).toBeNull();
    expect(half.phoenix!.subaccounts![0]!.eligible).toBeNull();
  });
  it('keeps subaccounts apart and refuses non-zero subaccounts and other markets', () => {
    const b = buildPortfolio('x', spot, market, { slot: 1, accountState: 'warm', subaccounts: [sub(-400n), sub(-100n, { index: 1, isolatedLike: true }), sub(-50n, { index: 2, otherPositions: [{ symbol: 'BTC', lots: 5n }] })] }, now);
    const s = b.phoenix!.subaccounts!;
    expect(s.map((x) => x.eligible)).toEqual([true, false, false]);
    expect(s[1]!.exposure!.perp_atoms).toBe('-1000000000');
    expect(b.warnings.join(' ')).toMatch(/never combined/);
  });
});

describe('guards', () => {
  it('rate limits per key and recovers', () => {
    const r = new RateLimiter(2, 1000);
    expect([r.take('a', 0), r.take('a', 1), r.take('b', 2)]).toEqual([0, 0, 0]);
    expect(r.take('a', 3)).toBeGreaterThan(0);
    expect(r.take('a', 1500)).toBe(0);
  });
  it('caches briefly', () => {
    const c = new TtlCache<number>(100);
    c.set('k', 1, 0);
    expect(c.get('k', 50)?.v).toBe(1);
    expect(c.get('k', 150)).toBeNull();
  });
  it('allows CORS only for listed origins', () => {
    expect(corsHeaders('https://evil.example', { PORTFOLIO_ALLOWED_ORIGINS: 'https://ok.example' })['access-control-allow-origin']).toBeUndefined();
    expect(corsHeaders('https://ok.example', { PORTFOLIO_ALLOWED_ORIGINS: 'https://ok.example' })['access-control-allow-origin']).toBe('https://ok.example');
    expect(corsHeaders('https://ok.example', {})['access-control-allow-origin']).toBeUndefined();
  });
  it('orders RPC Helius, OrbitFlare, public and omits missing keys', () => {
    expect(rpcChain({ HELIUS_API_KEY: 'a', ORBITFLARE_API_KEY: 'b' }).map((u) => u.name)).toEqual(['helius', 'orbitflare', 'public']);
    expect(rpcChain({}).map((u) => u.name)).toEqual(['public']);
  });
  it('validates addresses', () => {
    expect(isSolanaAddress('11111111111111111111111111111111')).toBe(true);
    expect(isSolanaAddress('abc')).toBe(false);
    expect(isSolanaAddress('0'.repeat(44))).toBe(false);
  });
});
