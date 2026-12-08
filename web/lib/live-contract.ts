import { z } from 'zod';

/** Response of `GET /api/portfolio?address=...` (heddle.portfolio/1). Mirrors lib/portfolio/build.ts. null means "could not be read", never zero. */
const big = z.string().regex(/^-?\d{1,40}$/).transform((v) => BigInt(v));
const bigN = big.nullable();

const Reason = z.object({ code: z.string(), title: z.string(), detail: z.string() });
const Sub = z.object({
  subaccount: z.number().int(),
  sol_perp_lots: big,
  other_positions: z.array(z.object({ symbol: z.string(), lots: big })),
  resting_orders: z.number().int(),
  exposure: z.object({ spot_atoms: big, perp_atoms: big, net_atoms: big, matched_atoms: big, unmatched_spot_atoms: big }).nullable(),
  eligible: z.boolean().nullable(),
  reasons: z.array(Reason),
});

export const PortfolioOk = z.object({
  ok: z.literal(true),
  schema: z.literal('heddle.portfolio/1'),
  provenance: z.literal('mainnet-readonly-data'),
  execution_enabled: z.literal(false),
  address: z.string(),
  fetched_at: z.string(),
  freshness: z.object({ rpc_slot: z.number().nullable(), phoenix_slot: z.number().nullable(), cache_age_ms: z.number(), rpc_provider: z.string().nullable() }),
  spot: z.object({ sol_lamports: bigN, wsol_atoms: bigN, usdc_atoms: bigN }),
  market: z.object({ symbol: z.string(), asset_id: z.number(), status: z.string(), base_lots_decimals: z.number(), atoms_per_lot: big, tick_size_quote_lots_per_base_lot: z.number() }).nullable(),
  phoenix: z.object({ account_state: z.string().nullable(), subaccounts: z.array(Sub).nullable() }).nullable(),
  warnings: z.array(z.string()),
});
export const PortfolioErr = z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) });
export const PortfolioResponse = z.union([PortfolioOk, PortfolioErr]);
export type PortfolioOkT = z.output<typeof PortfolioOk>;
export type SubT = z.output<typeof Sub>;
