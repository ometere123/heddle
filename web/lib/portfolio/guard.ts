/** Small request guards for the portfolio route: CORS allow-list, per-IP rate limit, short cache. In-memory, per server instance (documented limitation). */
export function corsHeaders(origin: string | null, env: Record<string, string | undefined> = process.env): Record<string, string> {
  const allowed = (env.PORTFOLIO_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) return { 'access-control-allow-origin': origin, vary: 'origin', 'access-control-allow-methods': 'GET, OPTIONS' };
  return { vary: 'origin' };
}

export class RateLimiter {
  private hits = new Map<string, number[]>();
  private max: number;
  private windowMs: number;
  constructor(max: number, windowMs: number) { this.max = max; this.windowMs = windowMs; }
  /** Returns 0 if allowed, else seconds to wait. */
  take(key: string, now = Date.now()): number {
    const fresh = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (fresh.length >= this.max) { this.hits.set(key, fresh); return Math.ceil((this.windowMs - (now - fresh[0]!)) / 1000); }
    fresh.push(now); this.hits.set(key, fresh);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (v.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
    return 0;
  }
}

export class TtlCache<T> {
  private m = new Map<string, { at: number; v: T }>();
  private ttlMs: number;
  private cap: number;
  constructor(ttlMs: number, cap = 500) { this.ttlMs = ttlMs; this.cap = cap; }
  get(k: string, now = Date.now()): { v: T; ageMs: number } | null { const e = this.m.get(k); return e && now - e.at < this.ttlMs ? { v: e.v, ageMs: now - e.at } : null; }
  set(k: string, v: T, now = Date.now()) { if (this.m.size >= this.cap) this.m.delete(this.m.keys().next().value as string); this.m.set(k, { at: now, v }); }
}
