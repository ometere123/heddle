import { z } from 'zod';

/** Response of `GET /api/portfolio?address=...` (read-only mainnet data). Mirrors the contract agreed with the API owner. */
const big = z.union([z.string().regex(/^-?\d{1,40}$/), z.number().int()]).transform((v) => BigInt(v));

export const PortfolioOk = z.object({
  ok: z.literal(true),
  provenance: z.literal('mainnet-readonly-data'),
  slot: z.number().int().nonnegative(),
  fetched_at: z.string(),
  address: z.string(),
  spot: z.object({ sol_lamports: big, wsol_atoms: big, usdc_atoms: big }),
  perp: z.object({ found: z.boolean(), sol_perp_base_lots: big.nullable().optional(), notes: z.array(z.string()).default([]) }),
  exposure: z.object({ spot_atoms: big, perp_atoms: big, net_atoms: big, matched_atoms: big, unmatched_atoms: big }),
  warnings: z.array(z.string()).default([]),
});
export const PortfolioErr = z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) });
export const PortfolioResponse = z.union([PortfolioOk, PortfolioErr]);
export type PortfolioOkT = z.output<typeof PortfolioOk>;
