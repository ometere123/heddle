import { NextResponse, type NextRequest } from 'next/server';
import { isSolanaAddress } from '@/lib/base58';
import { buildPortfolio, type PortfolioBody } from '@/lib/portfolio/build';
import { readPhoenix, readSolMarket, readSpot } from '@/lib/portfolio/fetch';
import { corsHeaders, RateLimiter, TtlCache } from '@/lib/portfolio/guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = new RateLimiter(20, 60_000);
const cache = new TtlCache<PortfolioBody>(15_000);

const err = (status: number, code: string, message: string, headers: Record<string, string>, extra: Record<string, string> = {}) =>
  NextResponse.json({ ok: false, error: { code, message } }, { status, headers: { 'cache-control': 'no-store', ...headers, ...extra } });

export function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: { ...corsHeaders(req.headers.get('origin')), 'access-control-allow-headers': 'accept', 'access-control-max-age': '600' } });
}

export async function GET(req: NextRequest) {
  const cors = corsHeaders(req.headers.get('origin'));
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
  const wait = limiter.take(ip);
  if (wait > 0) return err(429, 'rate_limited', 'Too many requests. Try again shortly.', cors, { 'retry-after': String(wait) });
  const address = (req.nextUrl.searchParams.get('address') ?? '').trim();
  if (!isSolanaAddress(address)) return err(400, 'invalid_address', 'The address must be a 32-byte base58 Solana public key.', cors);

  const hit = cache.get(address);
  if (hit) return NextResponse.json({ ...hit.v, freshness: { ...hit.v.freshness, cache_age_ms: hit.ageMs } }, { headers: { 'cache-control': 'no-store', ...cors } });

  const [spot, market, px] = await Promise.all([readSpot(address), readSolMarket(), readPhoenix(address)]);
  if (!spot && !market && !px) return err(502, 'upstream_unavailable', 'No data source answered. Nothing is shown rather than guessing.', cors);
  const body = buildPortfolio(address, spot, market, px, new Date());
  cache.set(address, body);
  return NextResponse.json(body, { headers: { 'cache-control': 'no-store', ...cors } });
}
