/** Heddle guard Params v3 (164 bytes) and error map. Mirror of crates/heddle-ix/src/lib.rs (conformance: tests/sandbox/params.test.ts). */
import { bytesToHex } from '../hex.ts';

export const PARAMS_LEN = 164;
export const PARAMS_VERSION = 3;
export const IX_PRE = 0;
export const IX_POST = 1;
export const OP_UNWIND = 1;
export const SPOT_NATIVE_SOL = 1;

export interface Params {
  version: number;
  op: number;
  spotMode: number;
  spotDecimals: number;
  assetId: number;
  gtiCount: number;
  atbCount: number;
  maxBasisBps: number;
  nonce: bigint;
  validUntilSlot: bigint;
  expectedSpotBefore: bigint;
  expectedPerpBefore: bigint;
  expectedQuoteBefore: bigint;
  spotSellAtoms: bigint;
  perpReduceLots: bigint;
  quoteMinOutAtoms: bigint;
  perpPriceLimitTicks: bigint;
  spotMint: Uint8Array;
  quoteMint: Uint8Array;
  equityBeforeMaxAtoms: bigint;
  equityAfterMinAtoms: bigint;
}

export function encodeParams(p: Params): Uint8Array {
  if (p.spotMint.length !== 32 || p.quoteMint.length !== 32) throw new Error('mint must be 32 bytes');
  const b = new Uint8Array(PARAMS_LEN);
  const v = new DataView(b.buffer);
  b[0] = p.version;
  b[1] = p.op;
  b[2] = p.spotMode;
  b[3] = p.spotDecimals;
  v.setUint32(4, p.assetId, true);
  b[8] = p.gtiCount;
  b[9] = p.atbCount;
  v.setUint16(10, p.maxBasisBps, true);
  v.setBigUint64(12, p.nonce, true);
  v.setBigUint64(20, p.validUntilSlot, true);
  v.setBigUint64(28, p.expectedSpotBefore, true);
  v.setBigInt64(36, p.expectedPerpBefore, true);
  v.setBigUint64(44, p.expectedQuoteBefore, true);
  v.setBigUint64(52, p.spotSellAtoms, true);
  v.setBigUint64(60, p.perpReduceLots, true);
  v.setBigUint64(68, p.quoteMinOutAtoms, true);
  v.setBigUint64(76, p.perpPriceLimitTicks, true);
  b.set(p.spotMint, 84);
  b.set(p.quoteMint, 116);
  v.setBigInt64(148, p.equityBeforeMaxAtoms, true);
  v.setBigInt64(156, p.equityAfterMinAtoms, true);
  return b;
}

export const encodeParamsHex = (p: Params): string => bytesToHex(encodeParams(p));

export const GUARD_ERRORS: Readonly<Record<number, string>> = {
  6000: 'BadInstruction', 6001: 'BadParams', 6002: 'NotTopLevel', 6003: 'MissingPost', 6004: 'PostNotLast',
  6005: 'PreMismatch', 6006: 'DisallowedInstruction', 6007: 'WrongAccount', 6008: 'MissingSigner',
  6009: 'AuthorizationExpired', 6010: 'StaleSpotState', 6011: 'StalePerpState', 6012: 'StaleQuoteState',
  6013: 'LotSizeMismatch', 6014: 'DirectionViolation', 6015: 'SpotDeltaMismatch', 6016: 'PerpDeltaMismatch',
  6017: 'ExposureInvariantViolated', 6018: 'ProceedsBelowMinimum', 6019: 'HawkeyeFailure', 6020: 'AssetNotFound',
  6021: 'Overflow', 6022: 'DuplicateGuard', 6023: 'MissingPhoenixOrder', 6024: 'OrderMismatch',
  6025: 'PriceBoundViolated', 6026: 'SpotLegMismatch', 6027: 'CostBoundViolated', 6028: 'EquityAboveCeiling',
  6029: 'UnsupportedAccount', 6030: 'QuoteMappingMismatch',
};
