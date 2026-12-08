import { NextResponse } from 'next/server';
import { errBody, SandboxError } from './service.ts';
import { rateLimit } from './session.ts';

/** Shared route wrapper: rate limit, bounded JSON body, error mapping, no-store. */
export async function handle(req: Request, fn: (body: Record<string, unknown>) => unknown | Promise<unknown>): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const ip = (req.headers.get('x-forwarded-for') ?? 'local').split(',')[0]!.trim().slice(0, 64);
    if (!rateLimit(ip)) throw new SandboxError('rate_limited', 'Too many requests; slow down.', 429);
    const text = await req.text();
    if (text.length > 16_384) throw new SandboxError('bad_request', 'Request body too large.', 413);
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw new SandboxError('bad_request', 'Body must be JSON.');
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new SandboxError('bad_request', 'Body must be a JSON object.');
    return NextResponse.json(await fn(body as Record<string, unknown>), { headers });
  } catch (e) {
    if (e instanceof SandboxError) return NextResponse.json(errBody(e), { status: e.status, headers });
    console.error('sandbox internal error', e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, error: { code: 'internal', message: 'Internal sandbox error.' } }, { status: 500, headers });
  }
}
