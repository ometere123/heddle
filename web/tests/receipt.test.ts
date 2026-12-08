import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PRE_RECORD_LEN, RECEIPT_LEN, decodePreRecord, decodePreRecordHex, decodeReceipt, decodeReceiptHex, diffDecoded, diffPre, encodePreRecord, encodeReceipt, encodeReceiptHex, type Receipt } from '../lib/receipt.ts';
import { bytesToHex, hexToBytes } from '../lib/hex.ts';
import { allResults } from '../lib/evidence.ts';
import { loadEvidence, loadGolden } from './helpers.ts';

const g = loadGolden();
const e = loadEvidence();
const asBig = (v: string | number) => BigInt(v);

describe('golden vectors from the Rust heddle-ix crate (byte for byte)', () => {
  it('has the documented sizes', () => {
    expect(g.receipt_len).toBe(RECEIPT_LEN);
    expect(g.pre_record_len).toBe(PRE_RECORD_LEN);
  });
  it.each(g.receipts.map((r) => [r.name, r] as const))('receipt %s decodes to the Rust fields and re-encodes to the same bytes', (_n, r) => {
    const d = decodeReceiptHex(r.record.hex);
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    const decoded = Object.fromEntries(Object.entries(r.record.decoded).map(([k, v]) => [k, typeof v === 'number' ? v : asBig(v)]));
    expect(diffDecoded(d.receipt, decoded as never)).toEqual([]);
    expect(encodeReceiptHex(d.receipt)).toBe(r.record.hex);
    expect(createHash('sha256').update(Buffer.from(hexToBytes(r.record.hex))).digest('hex')).toBe(r.record.sha256);
  });
  it.each(g.pre_records.map((r) => [r.name, r] as const))('pre-record %s decodes to the Rust fields and re-encodes to the same bytes', (_n, r) => {
    const d = decodePreRecordHex(r.record.hex);
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    expect(diffPre(d.pre, { spot: asBig(r.record.spot!), perp_lots: asBig(r.record.perp_lots!), wallet_quote: asBig(r.record.wallet_quote!), collateral: asBig(r.record.collateral!), quote_basis: asBig(r.record.quote_basis!), funding: asBig(r.record.funding!), equity: asBig(r.record.equity!), equity_before_max: asBig(r.record.equity_before_max!) })).toEqual([]);
    expect(bytesToHex(encodePreRecord(d.pre))).toBe(r.record.hex);
  });
  it('the guard error table covers 6000..=6030 contiguously', () => {
    expect(g.errors.map((x) => x.code)).toEqual(Array.from({ length: 31 }, (_, i) => 6000 + i));
  });
});

describe('receipt v2 codec', () => {
  const sample: Receipt = {
    version: 2, status: 1, spotMode: 1, assetId: 7, nonce: 9n, slot: 10n, spotBefore: 100n, spotAfter: 50n, perpBeforeLots: -10n, perpAfterLots: -5n,
    quoteBefore: 1n, quoteAfter: 2n, spotSoldAtoms: 50n, perpReducedLots: 5n, atomsPerLot: 10n, exposureBefore: 0n, exposureAfter: 0n,
    equityAfter: -3n, collateralAfter: 9_998_447_204n, quoteBasisAfter: -7n, fundingAfter: 11n, equityBeforeMax: 12n, equityAfterMin: -13n, quoteMinOut: 14n,
  };
  it('round-trips the sample used by the Rust unit test, including negative i64 and i128 fields', () => {
    const bytes = encodeReceipt(sample);
    expect(bytes).toHaveLength(192);
    const d = decodeReceipt(bytes);
    expect(d.ok && d.receipt).toEqual(sample);
    const wide = { ...sample, exposureBefore: -(10n ** 30n), exposureAfter: 10n ** 30n };
    const w = decodeReceipt(encodeReceipt(wide));
    expect(w.ok && w.receipt).toEqual(wide);
  });
  it('places the v2 fields at the documented offsets', () => {
    const dv = new DataView(encodeReceipt(sample).buffer);
    expect(dv.getBigInt64(136, true)).toBe(-3n);
    expect(dv.getBigInt64(144, true)).toBe(9_998_447_204n);
    expect(dv.getBigInt64(152, true)).toBe(-7n);
    expect(dv.getBigInt64(160, true)).toBe(11n);
    expect(dv.getBigInt64(168, true)).toBe(12n);
    expect(dv.getBigInt64(176, true)).toBe(-13n);
    expect(dv.getBigUint64(184, true)).toBe(14n);
  });
  it('rejects wrong lengths (including the v1 length), wrong magic and non-hex', () => {
    expect(decodeReceipt(new Uint8Array(136)).ok).toBe(false);
    expect(decodeReceipt(new Uint8Array(192)).ok).toBe(false);
    const bad = encodeReceipt(sample);
    bad[0] = 0x58;
    const r = decodeReceipt(bad);
    expect(!r.ok && r.reason).toMatch(/magic/);
    expect(decodeReceiptHex('zz').ok).toBe(false);
    expect(decodePreRecord(new Uint8Array(PRE_RECORD_LEN)).ok).toBe(false);
  });
});

describe('every receipt and pre-record in the evidence bundle', () => {
  it('decodes and agrees with its JSON mirror and its sha256', () => {
    let receipts = 0;
    let pres = 0;
    for (const sc of e.scenarios) {
      for (const r of allResults(sc)) {
        if (r.receipt) {
          receipts++;
          const d = decodeReceiptHex(r.receipt.hex);
          expect(d.ok, `${sc.id}/${r.lane}`).toBe(true);
          if (d.ok) expect(diffDecoded(d.receipt, r.receipt.decoded), `${sc.id}/${r.lane}`).toEqual([]);
          expect(createHash('sha256').update(Buffer.from(hexToBytes(r.receipt.hex))).digest('hex')).toBe(r.receipt.sha256);
        }
        if (r.pre_record) {
          pres++;
          const d = decodePreRecordHex(r.pre_record.hex);
          expect(d.ok, `${sc.id}/${r.lane}`).toBe(true);
          if (d.ok) expect(diffPre(d.pre, r.pre_record), `${sc.id}/${r.lane}`).toEqual([]);
        }
      }
    }
    expect(receipts).toBeGreaterThanOrEqual(8);
    expect(pres).toBeGreaterThan(receipts);
  });
});
