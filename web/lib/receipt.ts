/**
 * The two records the Heddle guard emits through `sol_log_data` (they appear in transaction logs as
 * `Program data: <base64>`). Byte-for-byte mirror of `crates/heddle-ix/src/lib.rs`.
 *
 * `HDDLRCPT` receipt v2, 192 bytes, emitted by `Post` (all little-endian):
 *   0..8   magic "HDDLRCPT"          8 version u8      9 status u8       10 spot_mode u8   11 pad
 *   12..16 asset_id u32              16 nonce u64      24 slot u64       32 spot_before u64
 *   40 spot_after u64                48 perp_before_lots i64             56 perp_after_lots i64
 *   64 quote_before u64              72 quote_after u64                  80 spot_sold_atoms u64
 *   88 perp_reduced_lots u64         96 atoms_per_lot u64                104 exposure_before i128
 *   120 exposure_after i128          136 equity_after i64                144 collateral_after i64
 *   152 quote_basis_after i64        160 funding_after i64               168 equity_before_max i64
 *   176 equity_after_min i64         184 quote_min_out u64
 *
 * `HDDLPRE1` pre-record, 96 bytes, emitted by `Pre` (the measured *before* state):
 *   0..8 magic "HDDLPRE1"   8 version u8   9 spot_mode u8   10..12 pad   12 asset_id u32   16 nonce u64
 *   24 slot u64   32 spot u64   40 perp_lots i64   48 wallet_quote u64   56 collateral i64
 *   64 quote_basis i64   72 funding i64   80 equity i64   88 equity_before_max i64
 *
 * Imported by Node scripts too: keep it erasable-syntax-only with explicit `.ts` relative imports.
 */
import { bytesToHex, hexToBytes, isHex } from './hex.ts';

export const RECEIPT_LEN = 192;
export const RECEIPT_MAGIC = 'HDDLRCPT';
export const RECEIPT_VERSION = 2;
export const PRE_RECORD_LEN = 96;
export const PRE_RECORD_MAGIC = 'HDDLPRE1';

export interface Receipt {
  version: number;
  status: number;
  spotMode: number;
  assetId: number;
  nonce: bigint;
  slot: bigint;
  spotBefore: bigint;
  spotAfter: bigint;
  perpBeforeLots: bigint;
  perpAfterLots: bigint;
  quoteBefore: bigint;
  quoteAfter: bigint;
  spotSoldAtoms: bigint;
  perpReducedLots: bigint;
  atomsPerLot: bigint;
  exposureBefore: bigint;
  exposureAfter: bigint;
  /** USDC equity after the unwind: wallet USDC + Phoenix collateral + signed quote basis + unsettled funding. */
  equityAfter: bigint;
  /** Remaining Phoenix collateral (venue collateral, not spendable USDC). */
  collateralAfter: bigint;
  quoteBasisAfter: bigint;
  fundingAfter: bigint;
  /** Echo of the authorised bounds the guard enforced. */
  equityBeforeMax: bigint;
  equityAfterMin: bigint;
  quoteMinOut: bigint;
}

export interface PreRecord {
  version: number;
  spotMode: number;
  assetId: number;
  nonce: bigint;
  slot: bigint;
  spot: bigint;
  perpLots: bigint;
  walletQuote: bigint;
  collateral: bigint;
  quoteBasis: bigint;
  funding: bigint;
  equity: bigint;
  equityBeforeMax: bigint;
}

export type DecodeResult = { ok: true; receipt: Receipt } | { ok: false; reason: string };
export type PreDecodeResult = { ok: true; pre: PreRecord } | { ok: false; reason: string };

const MASK64 = (1n << 64n) - 1n;

function getI128(dv: DataView, at: number): bigint {
  const lo = dv.getBigUint64(at, true);
  const hi = dv.getBigUint64(at + 8, true);
  return BigInt.asIntN(128, (hi << 64n) | lo);
}

function setI128(dv: DataView, at: number, v: bigint): void {
  const u = BigInt.asUintN(128, v);
  dv.setBigUint64(at, u & MASK64, true);
  dv.setBigUint64(at + 8, u >> 64n, true);
}

function checkFrame(bytes: Uint8Array, len: number, magic: string): string | null {
  if (bytes.length !== len) return `length is ${bytes.length} bytes, expected ${len}`;
  const got = new TextDecoder('latin1').decode(bytes.subarray(0, 8));
  if (got !== magic) return `magic is "${got.replace(/[^\x20-\x7e]/g, '?')}", expected "${magic}"`;
  return null;
}

export function decodeReceipt(bytes: Uint8Array): DecodeResult {
  const bad = checkFrame(bytes, RECEIPT_LEN, RECEIPT_MAGIC);
  if (bad) return { ok: false, reason: bad };
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    ok: true,
    receipt: {
      version: dv.getUint8(8),
      status: dv.getUint8(9),
      spotMode: dv.getUint8(10),
      assetId: dv.getUint32(12, true),
      nonce: dv.getBigUint64(16, true),
      slot: dv.getBigUint64(24, true),
      spotBefore: dv.getBigUint64(32, true),
      spotAfter: dv.getBigUint64(40, true),
      perpBeforeLots: dv.getBigInt64(48, true),
      perpAfterLots: dv.getBigInt64(56, true),
      quoteBefore: dv.getBigUint64(64, true),
      quoteAfter: dv.getBigUint64(72, true),
      spotSoldAtoms: dv.getBigUint64(80, true),
      perpReducedLots: dv.getBigUint64(88, true),
      atomsPerLot: dv.getBigUint64(96, true),
      exposureBefore: getI128(dv, 104),
      exposureAfter: getI128(dv, 120),
      equityAfter: dv.getBigInt64(136, true),
      collateralAfter: dv.getBigInt64(144, true),
      quoteBasisAfter: dv.getBigInt64(152, true),
      fundingAfter: dv.getBigInt64(160, true),
      equityBeforeMax: dv.getBigInt64(168, true),
      equityAfterMin: dv.getBigInt64(176, true),
      quoteMinOut: dv.getBigUint64(184, true),
    },
  };
}

export function decodeReceiptHex(hex: string): DecodeResult {
  if (!isHex(hex)) return { ok: false, reason: 'not a hex string' };
  return decodeReceipt(hexToBytes(hex));
}

export function encodeReceipt(r: Receipt): Uint8Array {
  const out = new Uint8Array(RECEIPT_LEN);
  out.set(new TextEncoder().encode(RECEIPT_MAGIC), 0);
  const dv = new DataView(out.buffer);
  dv.setUint8(8, r.version);
  dv.setUint8(9, r.status);
  dv.setUint8(10, r.spotMode);
  dv.setUint32(12, r.assetId, true);
  dv.setBigUint64(16, r.nonce, true);
  dv.setBigUint64(24, r.slot, true);
  dv.setBigUint64(32, r.spotBefore, true);
  dv.setBigUint64(40, r.spotAfter, true);
  dv.setBigInt64(48, r.perpBeforeLots, true);
  dv.setBigInt64(56, r.perpAfterLots, true);
  dv.setBigUint64(64, r.quoteBefore, true);
  dv.setBigUint64(72, r.quoteAfter, true);
  dv.setBigUint64(80, r.spotSoldAtoms, true);
  dv.setBigUint64(88, r.perpReducedLots, true);
  dv.setBigUint64(96, r.atomsPerLot, true);
  setI128(dv, 104, r.exposureBefore);
  setI128(dv, 120, r.exposureAfter);
  dv.setBigInt64(136, r.equityAfter, true);
  dv.setBigInt64(144, r.collateralAfter, true);
  dv.setBigInt64(152, r.quoteBasisAfter, true);
  dv.setBigInt64(160, r.fundingAfter, true);
  dv.setBigInt64(168, r.equityBeforeMax, true);
  dv.setBigInt64(176, r.equityAfterMin, true);
  dv.setBigUint64(184, r.quoteMinOut, true);
  return out;
}

export function encodeReceiptHex(r: Receipt): string {
  return bytesToHex(encodeReceipt(r));
}

export function decodePreRecord(bytes: Uint8Array): PreDecodeResult {
  const bad = checkFrame(bytes, PRE_RECORD_LEN, PRE_RECORD_MAGIC);
  if (bad) return { ok: false, reason: bad };
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    ok: true,
    pre: {
      version: dv.getUint8(8),
      spotMode: dv.getUint8(9),
      assetId: dv.getUint32(12, true),
      nonce: dv.getBigUint64(16, true),
      slot: dv.getBigUint64(24, true),
      spot: dv.getBigUint64(32, true),
      perpLots: dv.getBigInt64(40, true),
      walletQuote: dv.getBigUint64(48, true),
      collateral: dv.getBigInt64(56, true),
      quoteBasis: dv.getBigInt64(64, true),
      funding: dv.getBigInt64(72, true),
      equity: dv.getBigInt64(80, true),
      equityBeforeMax: dv.getBigInt64(88, true),
    },
  };
}

export function decodePreRecordHex(hex: string): PreDecodeResult {
  if (!isHex(hex)) return { ok: false, reason: 'not a hex string' };
  return decodePreRecord(hexToBytes(hex));
}

export function encodePreRecord(p: PreRecord): Uint8Array {
  const out = new Uint8Array(PRE_RECORD_LEN);
  out.set(new TextEncoder().encode(PRE_RECORD_MAGIC), 0);
  const dv = new DataView(out.buffer);
  dv.setUint8(8, p.version);
  dv.setUint8(9, p.spotMode);
  dv.setUint32(12, p.assetId, true);
  dv.setBigUint64(16, p.nonce, true);
  dv.setBigUint64(24, p.slot, true);
  dv.setBigUint64(32, p.spot, true);
  dv.setBigInt64(40, p.perpLots, true);
  dv.setBigUint64(48, p.walletQuote, true);
  dv.setBigInt64(56, p.collateral, true);
  dv.setBigInt64(64, p.quoteBasis, true);
  dv.setBigInt64(72, p.funding, true);
  dv.setBigInt64(80, p.equity, true);
  dv.setBigInt64(88, p.equityBeforeMax, true);
  return out;
}

/** The fields of `evidence.json`'s `receipt.decoded` (the JSON mirror of the bytes). */
export interface DecodedJson {
  version: number;
  status: number;
  asset_id: number;
  nonce: bigint;
  slot: bigint;
  spot_before: bigint;
  spot_after: bigint;
  perp_before_lots: bigint;
  perp_after_lots: bigint;
  quote_before: bigint;
  quote_after: bigint;
  spot_sold_atoms: bigint;
  perp_reduced_lots: bigint;
  atoms_per_lot: bigint;
  exposure_before: bigint;
  exposure_after: bigint;
  equity_after: bigint;
  collateral_after: bigint;
  quote_basis_after: bigint;
  funding_after: bigint;
  equity_before_max: bigint;
  equity_after_min: bigint;
  quote_min_out: bigint;
}

/** Names of the fields in which the decoded bytes and the JSON `decoded` object disagree (empty = identical). */
export function diffDecoded(r: Receipt, d: DecodedJson): string[] {
  const pairs: Array<[string, bigint | number, bigint | number]> = [
    ['version', r.version, d.version],
    ['status', r.status, d.status],
    ['asset_id', r.assetId, d.asset_id],
    ['nonce', r.nonce, d.nonce],
    ['slot', r.slot, d.slot],
    ['spot_before', r.spotBefore, d.spot_before],
    ['spot_after', r.spotAfter, d.spot_after],
    ['perp_before_lots', r.perpBeforeLots, d.perp_before_lots],
    ['perp_after_lots', r.perpAfterLots, d.perp_after_lots],
    ['quote_before', r.quoteBefore, d.quote_before],
    ['quote_after', r.quoteAfter, d.quote_after],
    ['spot_sold_atoms', r.spotSoldAtoms, d.spot_sold_atoms],
    ['perp_reduced_lots', r.perpReducedLots, d.perp_reduced_lots],
    ['atoms_per_lot', r.atomsPerLot, d.atoms_per_lot],
    ['exposure_before', r.exposureBefore, d.exposure_before],
    ['exposure_after', r.exposureAfter, d.exposure_after],
    ['equity_after', r.equityAfter, d.equity_after],
    ['collateral_after', r.collateralAfter, d.collateral_after],
    ['quote_basis_after', r.quoteBasisAfter, d.quote_basis_after],
    ['funding_after', r.fundingAfter, d.funding_after],
    ['equity_before_max', r.equityBeforeMax, d.equity_before_max],
    ['equity_after_min', r.equityAfterMin, d.equity_after_min],
    ['quote_min_out', r.quoteMinOut, d.quote_min_out],
  ];
  return pairs.filter(([, a, b]) => BigInt(a) !== BigInt(b)).map(([n]) => n);
}

/** The fields of `evidence.json`'s `pre_record` (the JSON mirror of the Pre record's bytes). */
export interface PreJson {
  spot: bigint;
  perp_lots: bigint;
  wallet_quote: bigint;
  collateral: bigint;
  quote_basis: bigint;
  funding: bigint;
  equity: bigint;
  equity_before_max: bigint;
}

export function diffPre(p: PreRecord, d: PreJson): string[] {
  const pairs: Array<[string, bigint, bigint]> = [
    ['spot', p.spot, d.spot],
    ['perp_lots', p.perpLots, d.perp_lots],
    ['wallet_quote', p.walletQuote, d.wallet_quote],
    ['collateral', p.collateral, d.collateral],
    ['quote_basis', p.quoteBasis, d.quote_basis],
    ['funding', p.funding, d.funding],
    ['equity', p.equity, d.equity],
    ['equity_before_max', p.equityBeforeMax, d.equity_before_max],
  ];
  return pairs.filter(([, a, b]) => a !== b).map(([n]) => n);
}
