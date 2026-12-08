import { classifyStrategy, type Reason } from '../strategy.ts';
import type { PhoenixState, SolMarket, Spot } from './fetch.ts';

export interface SubView {
  subaccount: number;
  sol_perp_lots: string;
  other_positions: Array<{ symbol: string; lots: string }>;
  resting_orders: number;
  /** Exposure uses native SOL only: wSOL is not sold by an unwind. null when an input is unavailable. */
  exposure: { spot_atoms: string; perp_atoms: string; net_atoms: string; matched_atoms: string; unmatched_spot_atoms: string } | null;
  eligible: boolean | null;
  reasons: Reason[];
}

const s = (v: bigint | null) => (v === null ? null : v.toString());

/** Pure assembly. Anything that could not be read is null, never zero. */
export function buildPortfolio(address: string, spot: Spot | null, market: SolMarket | null, px: PhoenixState | null, now: Date, cacheAgeMs = 0) {
  const warnings: string[] = [];
  if (!spot) warnings.push('Wallet balances could not be read from any RPC provider; they are shown as unavailable, not zero.');
  if (!market) warnings.push('Phoenix market metadata is unavailable, so lot sizes are unknown and exposure is not computed.');
  if (!px) warnings.push('Phoenix positions are unavailable; the perp side is unknown, not zero.');
  if (px?.accountState === 'cold') warnings.push('Phoenix reports this trader as cold (no recent activity). An address that was never registered looks the same, so an empty result does not prove an account exists.');
  if (px && px.subaccounts.length > 1) warnings.push('Several Phoenix subaccounts exist. They are listed separately and never combined; an unwind can only pair spot with one subaccount you choose.');
  if (spot && spot.wsolAtoms > 0n) warnings.push('Wrapped SOL is listed but not counted as spot: Heddle sells native SOL only.');
  warnings.push('Only Phoenix trader PDA 0 is read. Other trader PDAs under this wallet are not queried.');
  if (px && market && px.slot - market.phoenixSlot > 150) warnings.push('Phoenix market data and trader state come from slots more than 150 apart.');

  const subs: SubView[] | null = px
    ? px.subaccounts.map((a) => {
        const base = { subaccount: a.index, sol_perp_lots: a.solPerpLots.toString(), other_positions: a.otherPositions.map((o) => ({ symbol: o.symbol, lots: o.lots.toString() })), resting_orders: a.restingOrders };
        if (!spot || !market) return { ...base, exposure: null, eligible: null, reasons: [] };
        const r = classifyStrategy({ spotAtoms: spot.solLamports, perpLots: a.solPerpLots, atomsPerLot: market.atomsPerLot, otherPerpLots: a.otherPositions.reduce((x, o) => x + (o.lots < 0n ? -o.lots : o.lots), 0n), restingOrders: a.restingOrders > 0, isolatedChild: a.isolatedLike, spotCollateral: a.spotCollateralSymbols.includes('SOL') });
        const perpAtoms = a.solPerpLots * market.atomsPerLot;
        const net = spot.solLamports + perpAtoms;
        const matched = r.supported ? r.matchedAtoms : a.solPerpLots < 0n ? (spot.solLamports < -perpAtoms ? spot.solLamports : -perpAtoms) : 0n;
        return { ...base, exposure: { spot_atoms: s(spot.solLamports)!, perp_atoms: perpAtoms.toString(), net_atoms: net.toString(), matched_atoms: matched.toString(), unmatched_spot_atoms: (spot.solLamports - matched).toString() }, eligible: r.supported, reasons: r.supported ? [] : r.reasons };
      })
    : null;

  return {
    ok: true as const,
    schema: 'heddle.portfolio/1' as const,
    provenance: 'mainnet-readonly-data' as const,
    execution_enabled: false as const,
    address,
    fetched_at: now.toISOString(),
    freshness: { rpc_slot: spot?.slot ?? null, phoenix_slot: px?.slot ?? null, cache_age_ms: cacheAgeMs, rpc_provider: spot?.rpc ?? null },
    spot: { sol_lamports: s(spot?.solLamports ?? null), wsol_atoms: s(spot?.wsolAtoms ?? null), usdc_atoms: s(spot?.usdcAtoms ?? null) },
    market: market ? { symbol: market.symbol, asset_id: market.assetId, status: market.status, base_lots_decimals: market.baseLotsDecimals, atoms_per_lot: market.atomsPerLot.toString(), tick_size_quote_lots_per_base_lot: market.tickSizeInQuoteLotsPerBaseLot } : null,
    phoenix: px ? { account_state: px.accountState, subaccounts: subs } : null,
    warnings,
  };
}
export type PortfolioBody = ReturnType<typeof buildPortfolio>;
