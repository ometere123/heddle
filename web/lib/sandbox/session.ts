/**
 * Stateless sessions. No database: a session is an HMAC-signed token {baseWorld, ops[], nonce, expiry}. Every request
 * rebuilds state by deterministically replaying `ops` from the base world, so sessions are isolated, resettable,
 * tamper-evident (HMAC) and replay-safe (each op has an index; the server only accepts opIndex === ops.length).
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const MAX_OPS = 8;
export const SESSION_TTL_MS = 30 * 60 * 1000;

export type Adversarial = 'expired' | 'stale_spot';

/** One executed operation, as replayed. Everything needed to rebuild the identical transaction. */
export interface Op {
  strategyId: string;
  conditionId: string;
  lots: number;
  minUsdcAtoms: string;
  maxCostAtoms: string;
  /** Judge-only adversarial authorisation (golden `expired` / `stale_spot` limit sets). */
  adversarial?: Adversarial;
}

export interface SessionPayload {
  v: 1;
  sid: string;
  baseWorld: string;
  /** Wallet the session is bound to (base58) or null for guest mode. */
  wallet: string | null;
  ops: Op[];
  nonce: string;
  exp: number;
}

let instanceSecret: Buffer | null = null;
function secret(): Buffer {
  const env = process.env.SESSION_SECRET;
  if (env && env.length >= 16) return Buffer.from(env, 'utf8');
  // No configured secret. On Vercel every instance of a deployment shares VERCEL_DEPLOYMENT_ID, so derive a
  // deployment-scoped key: sessions then survive across instances. This is NOT secret (the id is not confidential),
  // so it only gives tamper-evidence against casual edits. Sessions here are simulations: state is always replayed
  // from the base world and wallet authorisations are verified separately, so forging a token gains nothing financial.
  // Set SESSION_SECRET for a real secret. Off Vercel (dev/tests): random per process.
  const dep = process.env.VERCEL_DEPLOYMENT_ID;
  if (dep) return createHash('sha256').update(`heddle-sandbox-session-v1|${dep}`).digest();
  instanceSecret ??= randomBytes(32);
  return instanceSecret;
}
export const usingEphemeralSecret = (): boolean => !(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16);
export const secretMode = (): 'configured' | 'deployment-derived' | 'per-process' =>
  !usingEphemeralSecret() ? 'configured' : process.env.VERCEL_DEPLOYMENT_ID ? 'deployment-derived' : 'per-process';

const b64u = (b: Buffer): string => b.toString('base64url');

export function signSession(p: SessionPayload): string {
  const body = b64u(Buffer.from(JSON.stringify(p), 'utf8'));
  const mac = b64u(createHmac('sha256', secret()).update(body).digest());
  return `${body}.${mac}`;
}

export type VerifyResult = { ok: true; payload: SessionPayload } | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' };

export function verifySession(token: unknown, now = Date.now()): VerifyResult {
  if (typeof token !== 'string' || token.length > 8192) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  const expect = createHmac('sha256', secret()).update(parts[0]).digest();
  let got: Buffer;
  try {
    got = Buffer.from(parts[1], 'base64url');
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (got.length !== expect.length || !timingSafeEqual(got, expect)) return { ok: false, reason: 'bad_signature' };
  let p: SessionPayload;
  try {
    p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as SessionPayload;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (p.v !== 1 || !Array.isArray(p.ops) || p.ops.length > MAX_OPS) return { ok: false, reason: 'malformed' };
  if (typeof p.exp !== 'number' || p.exp < now) return { ok: false, reason: 'expired' };
  return { ok: true, payload: p };
}

export function newSession(baseWorld: string, wallet: string | null, now = Date.now()): SessionPayload {
  return { v: 1, sid: randomBytes(9).toString('base64url'), baseWorld, wallet, ops: [], nonce: randomBytes(12).toString('base64url'), exp: now + SESSION_TTL_MS };
}

// ---- best-effort per-IP rate limit (in-memory, per instance; not a security boundary) ----
const hits = new Map<string, number[]>();
export function rateLimit(ip: string, limit = 30, windowMs = 60_000, now = Date.now()): boolean {
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    hits.set(ip, arr);
    return false;
  }
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) for (const k of hits.keys()) { hits.delete(k); if (hits.size < 2500) break; }
  return true;
}
