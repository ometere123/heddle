/** Exact, integer-only number formatting. Authoritative values are bigint atoms; display never touches floats. */

export const SOL_DECIMALS = 9;
export const USDC_DECIMALS = 6;
const MINUS = '−';

const pow10 = (n: number): bigint => 10n ** BigInt(n);

function group3(int: bigint): string {
  return int.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Round-half-away-from-zero to `dp` decimals of a `decimals`-decimal fixed-point integer. */
export function fmtUnits(atoms: bigint, decimals: number, dp: number, opts: { sign?: boolean; group?: boolean; trim?: boolean } = {}): string {
  const neg = atoms < 0n;
  const a = neg ? -atoms : atoms;
  let intPart: bigint;
  let frac: string;
  if (dp >= decimals) {
    intPart = a / pow10(decimals);
    frac = (a % pow10(decimals)).toString().padStart(decimals, '0').padEnd(dp, '0');
  } else {
    const factor = pow10(decimals - dp);
    const q = (a + factor / 2n) / factor;
    intPart = q / pow10(dp);
    frac = dp === 0 ? '' : (q % pow10(dp)).toString().padStart(dp, '0');
  }
  if (opts.trim) frac = frac.replace(/0+$/, '').padEnd(Math.min(2, dp), '0');
  const body = `${opts.group === false ? intPart.toString() : group3(intPart)}${frac ? `.${frac}` : ''}`;
  const isZero = intPart === 0n && /^0*$/.test(frac);
  if (neg && !isZero) return `${MINUS}${body}`;
  if (opts.sign && !neg && !isZero) return `+${body}`;
  return body;
}

/** Exact decimal string of a fixed-point integer, trailing zeros trimmed (minimum 2 decimals). */
export function fmtExact(atoms: bigint, decimals: number): string {
  const neg = atoms < 0n;
  const a = neg ? -atoms : atoms;
  const int = a / pow10(decimals);
  const frac = (a % pow10(decimals)).toString().padStart(decimals, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${neg ? MINUS : ''}${group3(int)}.${frac}`;
}

export const fmtSol = (atoms: bigint, opts?: { sign?: boolean; dp?: number }) => fmtUnits(atoms, SOL_DECIMALS, opts?.dp ?? 4, { sign: opts?.sign });
export const fmtUsdc = (atoms: bigint, opts?: { sign?: boolean; dp?: number }) => fmtUnits(atoms, USDC_DECIMALS, opts?.dp ?? 2, { sign: opts?.sign });
export const solExact = (atoms: bigint) => fmtExact(atoms, SOL_DECIMALS);
export const usdcExact = (atoms: bigint) => fmtExact(atoms, USDC_DECIMALS);

/** Lamports as SOL, enough decimals to show a typical 5,000-lamport fee exactly. */
export const fmtLamportsAsSol = (lamports: bigint) => fmtUnits(lamports, SOL_DECIMALS, 6, { trim: true });

export function fmtLots(lots: bigint, opts: { sign?: boolean } = {}): string {
  const neg = lots < 0n;
  const body = group3(neg ? -lots : lots);
  return neg ? `${MINUS}${body}` : opts.sign && lots > 0n ? `+${body}` : body;
}

/** Basis points of `num / den` with one decimal (integer math, half-up). */
export function fmtBps(num: bigint, den: bigint): string {
  if (den <= 0n) return 'n/a';
  const x = (num * 100_000n + den / 2n) / den; // bps x 10
  return `${x / 10n}.${(x % 10n).toString()}`;
}

export function shortHex(hex: string, head = 8, tail = 6): string {
  return hex.length <= head + tail + 1 ? hex : `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

export function shortKey(key: string, n = 4): string {
  return key.length <= n * 2 + 1 ? key : `${key.slice(0, n)}…${key.slice(-n)}`;
}

export const absBig = (v: bigint): bigint => (v < 0n ? -v : v);
export const minBig = (a: bigint, b: bigint): bigint => (a < b ? a : b);
export const maxBig = (a: bigint, b: bigint): bigint => (a > b ? a : b);

export function describeExposure(deltaAtoms: bigint): string {
  if (deltaAtoms === 0n) return 'Net exposure unchanged';
  return deltaAtoms < 0n ? `${fmtSol(-deltaAtoms)} SOL more short than intended` : `${fmtSol(deltaAtoms)} SOL more long than intended`;
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
