// heddle-edge: read-only Solana JSON-RPC proxy + no-secret health endpoint.
// No sendTransaction, no signing, no AI/LLM. Upstream order: Helius -> OrbitFlare -> public mainnet RPC.
export interface Env {
  HELIUS_API_KEY?: string;
  ORBITFLARE_API_KEY?: string;
  CORS_ORIGINS?: string;
}

export const ALLOWED_METHODS = new Set([
  'getBalance', 'getAccountInfo', 'getMultipleAccounts', 'getTokenAccountsByOwner', 'getSlot',
  'getLatestBlockhash', 'getMinimumBalanceForRentExemption', 'simulateTransaction',
]);
export const MAX_BODY_BYTES = 32 * 1024;
export const MAX_ACCOUNTS = 100;
export const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
const UPSTREAM_TIMEOUT_MS = 8000;
const RATE_LIMIT = 60; // requests per window per IP, per isolate (in-memory: NOT global across isolates/colos)
const RATE_WINDOW_MS = 60_000;

export type Upstream = { name: 'helius' | 'orbitflare' | 'public'; url: string };

export function upstreams(env: Env): Upstream[] {
  const list: Upstream[] = [];
  if (env.HELIUS_API_KEY) list.push({ name: 'helius', url: `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(env.HELIUS_API_KEY)}` });
  if (env.ORBITFLARE_API_KEY) list.push({ name: 'orbitflare', url: `https://rpc.orbitflare.com?api_key=${encodeURIComponent(env.ORBITFLARE_API_KEY)}` });
  list.push({ name: 'public', url: PUBLIC_RPC });
  return list;
}

export type RpcCheck = { ok: true; body: string } | { ok: false; status: number; error: string };

/** Strict validation of a single JSON-RPC request object. Batches are rejected. */
export function validateRpc(raw: string): RpcCheck {
  if (raw.length > MAX_BODY_BYTES) return { ok: false, status: 413, error: 'body too large' };
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return { ok: false, status: 400, error: 'invalid JSON' }; }
  if (typeof j !== 'object' || j === null || Array.isArray(j)) return { ok: false, status: 400, error: 'single JSON-RPC object required' };
  const r = j as Record<string, unknown>;
  if (r.jsonrpc !== '2.0') return { ok: false, status: 400, error: 'jsonrpc must be "2.0"' };
  if (!(typeof r.id === 'number' || typeof r.id === 'string' || r.id === null)) return { ok: false, status: 400, error: 'bad id' };
  if (typeof r.method !== 'string' || !ALLOWED_METHODS.has(r.method)) return { ok: false, status: 403, error: 'method not allowed' };
  if (r.params !== undefined && !Array.isArray(r.params)) return { ok: false, status: 400, error: 'params must be an array' };
  const params = (r.params ?? []) as unknown[];
  if (r.method === 'getMultipleAccounts' && (!Array.isArray(params[0]) || (params[0] as unknown[]).length > MAX_ACCOUNTS)) {
    return { ok: false, status: 400, error: `getMultipleAccounts needs an array of <= ${MAX_ACCOUNTS} keys` };
  }
  if (r.method === 'simulateTransaction') {
    const cfg = params[1];
    if (typeof params[0] !== 'string') return { ok: false, status: 400, error: 'simulateTransaction needs a base64 transaction' };
    if (cfg !== undefined && (typeof cfg !== 'object' || cfg === null || (cfg as Record<string, unknown>).encoding !== 'base64')) {
      return { ok: false, status: 400, error: 'simulateTransaction encoding must be base64' };
    }
  }
  return { ok: true, body: JSON.stringify({ jsonrpc: '2.0', id: r.id, method: r.method, params }) };
}

const buckets = new Map<string, { n: number; reset: number }>();
export function rateLimited(ip: string, now = Date.now()): boolean {
  const b = buckets.get(ip);
  if (!b || now >= b.reset) {
    if (buckets.size > 5000) buckets.clear();
    buckets.set(ip, { n: 1, reset: now + RATE_WINDOW_MS });
    return false;
  }
  b.n += 1;
  return b.n > RATE_LIMIT;
}
export function resetRateLimit(): void { buckets.clear(); }

function cors(env: Env, req: Request): Record<string, string> {
  const allowed = (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get('origin') ?? '';
  const allow = allowed.includes('*') ? '*' : allowed.includes(origin) ? origin : '';
  const h: Record<string, string> = { vary: 'origin', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' };
  if (allow) h['access-control-allow-origin'] = allow;
  return h;
}

function json(data: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
}

export async function proxy(body: string, env: Env, doFetch: typeof fetch = fetch): Promise<{ status: number; text: string; upstream: string } | null> {
  for (const u of upstreams(env)) {
    try {
      const res = await doFetch(u.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (res.status >= 500 || res.status === 429 || res.status === 401 || res.status === 403) continue; // provider problem: next in chain
      return { status: res.status, text: await res.text(), upstream: u.name };
    } catch { /* timeout / network: next in chain */ }
  }
  return null;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const c = cors(env, req);
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: c });
    if (url.pathname === '/v1/health' && req.method === 'GET') {
      return json({ ok: true, service: 'heddle-edge', providers: { helius: !!env.HELIUS_API_KEY, orbitflare: !!env.ORBITFLARE_API_KEY, public: true }, methods: [...ALLOWED_METHODS] }, 200, c);
    }
    if (url.pathname === '/v1/rpc' && req.method === 'POST') {
      const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
      if (rateLimited(ip)) return json({ error: 'rate limited' }, 429, { ...c, 'retry-after': '60' });
      const raw = await req.text();
      const v = validateRpc(raw);
      if (!v.ok) return json({ error: v.error }, v.status, c);
      const out = await proxy(v.body, env);
      if (!out) return json({ error: 'all upstream providers failed' }, 502, c);
      return new Response(out.text, { status: out.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-heddle-upstream': out.upstream, ...c } });
    }
    return json({ error: 'not found' }, 404, c);
  },
};
