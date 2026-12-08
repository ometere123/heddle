/** Server-only, read-only data gathering for GET /api/portfolio. No signing, no writes. Keys come from process.env and never leave the server. */
import { z } from 'zod';

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
export const PHOENIX_API = 'https://perp-api.phoenix.trade';
const TIMEOUT_MS = 8000;

export interface Upstream { name: 'helius' | 'orbitflare' | 'public'; url: string }

export function rpcChain(env: Record<string, string | undefined> = process.env): Upstream[] {
  const list: Upstream[] = [];
  if (env.HELIUS_API_KEY) list.push({ name: 'helius', url: `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(env.HELIUS_API_KEY)}` });
  if (env.ORBITFLARE_API_KEY) list.push({ name: 'orbitflare', url: `https://rpc.orbitflare.com?api_key=${encodeURIComponent(env.ORBITFLARE_API_KEY)}` });
  list.push({ name: 'public', url: PUBLIC_RPC });
  return list;
}

async function rpcCall(u: Upstream, method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(u.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
  if (!res.ok) throw new Error(`http ${res.status}`);
  const j = (await res.json()) as { result?: unknown; error?: { message?: string } };
  if (j.error || j.result === undefined) throw new Error('rpc error');
  return j.result;
}

const Bal = z.object({ context: z.object({ slot: z.number() }), value: z.number() });
const Tok = z.object({ context: z.object({ slot: z.number() }), value: z.array(z.object({ account: z.object({ data: z.object({ parsed: z.object({ info: z.object({ tokenAmount: z.object({ amount: z.string().regex(/^\d+$/) }) }) }) }) }) })) });

export interface Spot { rpc: Upstream['name']; slot: number; solLamports: bigint; wsolAtoms: bigint; usdcAtoms: bigint }

/** Tries each provider in order; a provider that fails any of the three reads is skipped as a whole so figures share one source. */
export async function readSpot(address: string, chain: Upstream[] = rpcChain()): Promise<Spot | null> {
  for (const u of chain) {
    try {
      const tok = (mint: string) => rpcCall(u, 'getTokenAccountsByOwner', [address, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
      const [b, w, c] = await Promise.all([rpcCall(u, 'getBalance', [address, { commitment: 'confirmed' }]), tok(WSOL_MINT), tok(USDC_MINT)]);
      const bal = Bal.parse(b), ws = Tok.parse(w), us = Tok.parse(c);
      const sum = (t: z.output<typeof Tok>) => t.value.reduce((a, v) => a + BigInt(v.account.data.parsed.info.tokenAmount.amount), 0n);
      return { rpc: u.name, slot: Math.max(bal.context.slot, ws.context.slot, us.context.slot), solLamports: BigInt(bal.value), wsolAtoms: sum(ws), usdcAtoms: sum(us) };
    } catch { /* next provider */ }
  }
  return null;
}

const Market = z.object({ symbol: z.string(), assetId: z.number(), marketStatus: z.string(), units: z.object({ tickSizeInQuoteLotsPerBaseLot: z.number(), baseLotsDecimals: z.number() }) });
const Markets = z.object({ slot: z.number(), markets: z.array(Market.passthrough()) });
export interface SolMarket { symbol: string; assetId: number; status: string; baseLotsDecimals: number; tickSizeInQuoteLotsPerBaseLot: number; atomsPerLot: bigint; phoenixSlot: number }

export async function readSolMarket(): Promise<SolMarket | null> {
  try {
    const res = await fetch(`${PHOENIX_API}/v1/view/markets`, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
    if (!res.ok) return null;
    const p = Markets.parse(await res.json());
    const m = p.markets.find((x) => x.symbol === 'SOL');
    if (!m || m.units.baseLotsDecimals > 9) return null;
    return { symbol: m.symbol, assetId: m.assetId, status: m.marketStatus, baseLotsDecimals: m.units.baseLotsDecimals, tickSizeInQuoteLotsPerBaseLot: m.units.tickSizeInQuoteLotsPerBaseLot, atomsPerLot: 10n ** BigInt(9 - m.units.baseLotsDecimals), phoenixSlot: p.slot };
  } catch { return null; }
}

const Sub = z.object({
  subaccountIndex: z.number(), collateral: z.string(),
  spotCollaterals: z.array(z.object({ symbol: z.string(), balance: z.string() }).passthrough()).default([]),
  positions: z.array(z.object({ symbol: z.string(), baseLotsRaw: z.string().optional(), basePositionLots: z.string().regex(/^-?\d+$/) }).passthrough()).default([]),
  orders: z.array(z.unknown()).default([]),
}).passthrough();
const Trader = z.object({ slot: z.number(), snapshot: z.object({ capabilities: z.object({ state: z.string().optional() }).passthrough().optional(), subaccounts: z.array(Sub) }).passthrough() });

export interface PhoenixSub { index: number; solPerpLots: bigint; otherPositions: Array<{ symbol: string; lots: bigint }>; restingOrders: number; spotCollateralSymbols: string[]; isolatedLike: boolean }
export interface PhoenixState { slot: number; accountState: string | null; subaccounts: PhoenixSub[] }

/** Phoenix trader PDA 0 for this authority. Subaccounts are kept apart; they are never summed. */
export async function readPhoenix(address: string): Promise<PhoenixState | null> {
  try {
    const res = await fetch(`${PHOENIX_API}/v1/trader/state/${encodeURIComponent(address)}`, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
    if (!res.ok) return null;
    const p = Trader.parse(await res.json());
    return {
      slot: p.slot, accountState: p.snapshot.capabilities?.state ?? null,
      subaccounts: p.snapshot.subaccounts.map((s) => ({
        index: s.subaccountIndex,
        solPerpLots: s.positions.filter((x) => x.symbol === 'SOL').reduce((a, x) => a + BigInt(x.basePositionLots), 0n),
        otherPositions: s.positions.filter((x) => x.symbol !== 'SOL').map((x) => ({ symbol: x.symbol, lots: BigInt(x.basePositionLots) })),
        restingOrders: s.orders.length,
        spotCollateralSymbols: s.spotCollaterals.filter((c) => c.balance !== '0').map((c) => c.symbol),
        isolatedLike: s.subaccountIndex !== 0,
      })),
    };
  } catch { return null; }
}
