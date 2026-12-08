/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodeParamsHex, GUARD_ERRORS, type Params } from '@/lib/sandbox/params';
import { base58Decode } from '@/lib/base58';

const golden = JSON.parse(readFileSync(fileURLToPath(new URL('../../../evidence/golden-vectors.json', import.meta.url)), 'utf8'));

function fromFields(f: Record<string, any>): Params {
  return {
    version: Number(f.version), op: Number(f.op), spotMode: Number(f.spot_mode), spotDecimals: Number(f.spot_decimals),
    assetId: Number(f.asset_id), gtiCount: Number(f.gti_count), atbCount: Number(f.atb_count), maxBasisBps: Number(f.max_basis_bps),
    nonce: BigInt(f.nonce), validUntilSlot: BigInt(f.valid_until_slot), expectedSpotBefore: BigInt(f.expected_spot_before),
    expectedPerpBefore: BigInt(f.expected_perp_before), expectedQuoteBefore: BigInt(f.expected_quote_before),
    spotSellAtoms: BigInt(f.spot_sell_atoms), perpReduceLots: BigInt(f.perp_reduce_lots), quoteMinOutAtoms: BigInt(f.quote_min_out_atoms),
    perpPriceLimitTicks: BigInt(f.perp_price_limit_ticks), spotMint: base58Decode(String(f.spot_mint))!, quoteMint: base58Decode(String(f.quote_mint))!,
    equityBeforeMaxAtoms: BigInt(f.equity_before_max_atoms), equityAfterMinAtoms: BigInt(f.equity_after_min_atoms),
  };
}

describe('sandbox params encoder', () => {
  it('reproduces every golden Params vector byte for byte', () => {
    expect(golden.params.length).toBeGreaterThan(0);
    for (const v of golden.params) expect(encodeParamsHex(fromFields(v.fields))).toBe(v.hex);
  });
  it('error map equals the golden error table', () => {
    for (const e of golden.errors) expect(GUARD_ERRORS[e.code]).toBe(e.name);
    expect(Object.keys(GUARD_ERRORS).length).toBe(golden.errors.length);
  });
});
