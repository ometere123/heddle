import { describe, expect, it } from 'vitest';
import { fmtBps, fmtExact, fmtLamportsAsSol, fmtLots, fmtSol, fmtUnits, fmtUsdc, shortHex, shortKey } from '../lib/format.ts';
import { sha256Hex } from '../lib/sha.ts';

describe('format', () => {
  it('USDC has 2 decimals, SOL 4, with exact atoms available', () => {
    expect(fmtUsdc(583_120_000n)).toBe('583.12');
    expect(fmtUsdc(1_234_567_890n)).toBe('1,234.57');
    expect(fmtSol(2_500_000_000n)).toBe('2.5000');
    expect(fmtExact(583_120_001n, 6)).toBe('583.120001');
    expect(fmtExact(7_500_000_000n, 9)).toBe('7.50');
  });
  it('rounds half away from zero and uses a true minus sign', () => {
    expect(fmtUsdc(5_000n)).toBe('0.01');
    expect(fmtUsdc(4_999n)).toBe('0.00');
    expect(fmtUsdc(-5_000n)).toBe('−0.01');
    expect(fmtSol(-1_500_000_000n)).toBe('−1.5000');
    expect(fmtSol(2_500_000_000n, { sign: true })).toBe('+2.5000');
    expect(fmtUnits(0n, 6, 2, { sign: true })).toBe('0.00');
  });
  it('never uses floating point for large values', () => {
    expect(fmtUsdc(123_456_789_012_345_678n)).toBe('123,456,789,012.35');
    expect(fmtSol(9_007_199_254_740_993n)).toBe('9,007,199.2547');
  });
  it('bps has one decimal', () => {
    expect(fmtBps(148_950n, 59_580_000n)).toBe('25.0');
    expect(fmtBps(1n, 3n)).toBe('3333.3');
    expect(fmtBps(1n, 0n)).toBe('n/a');
  });
  it('lots, lamports, hashes', () => {
    expect(fmtLots(-750n)).toBe('−750');
    expect(fmtLamportsAsSol(10_000n)).toBe('0.00001');
    expect(shortHex('0123456789abcdef0123456789abcdef', 6, 4)).toBe('012345…cdef');
    expect(shortKey('3p6oKbkC3Ek9dstxLBxUMHZzNia34Dm7oo5Ty7ggYBdL')).toBe('3p6o…YBdL');
  });
  it('sha256 known vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex(new Uint8Array([0x61, 0x62, 0x63]))).toBe(sha256Hex('abc'));
  });
});
