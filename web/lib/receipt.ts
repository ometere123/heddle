/**
 * The 136-byte `HDDLRCPT` receipt emitted by the Heddle guard's `Post` instruction.
 * Byte-for-byte mirror of `crates/heddle-ix/src/lib.rs` (`Receipt::encode` / `Receipt::decode`):
 *
 *   0..8   magic "HDDLRCPT"          8 version u8       9 status u8       10 spot_mode u8   11 pad
 *   12..16 asset_id u32              16 nonce u64       24 slot u64       32 spot_before u64
 *   40 spot_after u64                48 perp_before_lots i64              56 perp_after_lots i64
 *   64 quote_before u64              72 quote_after u64                   80 spot_sold_atoms u64
 *   88 perp_reduced_lots u64         96 atoms_per_lot u64                 104 exposure_before i128
 *   120 exposure_after i128          (all little-endian; 136 bytes in total)
 *
 * Imported by Node scripts too: keep it erasable-syntax-only with explicit `.ts` relative imports.
 */
import { bytesToHex, hexToBytes, isHex } from './hex.ts';

export const RECEIPT_LEN = 136;
export const RECEIPT_MAGIC = 'HDDLRCPT';
export const RECEIPT_VERSION = 1;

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
}

export type DecodeResult = { ok: true; receipt: Receipt } | { ok: false; reason: string };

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

export function decodeReceipt(bytes: Uint8Array): DecodeResult {
  if (bytes.length !== RECEIPT_LEN) return { ok: false, reason: `length is ${bytes.length} bytes, expected ${RECEIPT_LEN}` };
  const magic = new TextDecoder('latin1').decode(bytes.subarray(0, 8));
  if (magic !== RECEIPT_MAGIC) return { ok: false, reason: `magic is "${magic.replace(/[^\x20-\x7e]/g, '?')}", expected "${RECEIPT_MAGIC}"` };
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
  return out;
}

export function encodeReceiptHex(r: Receipt): string {
  return bytesToHex(encodeReceipt(r));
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
  ];
  return pairs.filter(([, a, b]) => BigInt(a) !== BigInt(b)).map(([n]) => n);
}
