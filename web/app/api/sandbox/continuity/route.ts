import { randomUUID } from 'node:crypto';
import { createSession, quote, execute } from '@/lib/sandbox/service';
import { getEngine } from '@/lib/sandbox/engine';
import { secretMode } from '@/lib/sandbox/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const INSTANCE = randomUUID().slice(0, 8); // differs between server instances; no secret

/**
 * Deployed continuity check. Step 1 (no query): open a guest session and commit a 400-lot unwind; returns the
 * successor token. Step 2 (`?token=`): continue that token with a 200-lot unwind on the resulting state. If the two
 * requests were served by different instances (different `instance`), the session survived across instances.
 */
export async function GET(req: Request): Promise<Response> {
  const token0 = new URL(req.url).searchParams.get('token');
  const hdr = { 'cache-control': 'no-store' };
  try {
    const engine = await getEngine();
    let token = token0;
    let lots = 200;
    if (!token) {
      token = createSession(engine, { mode: 'guest' }).token;
      lots = 400;
    }
    const base = { token, strategyId: 'sol-hedge', conditionId: 'none', lots };
    const q = quote(engine, base as never);
    if (!('limits' in q)) return Response.json({ ok: false, error: 'quote refused' }, { status: 400, headers: hdr });
    const r = execute(engine, {
      ...base,
      minUsdcAtoms: q.suggested.minUsdcAtoms,
      maxCostAtoms: q.suggested.maxCostAtoms,
      opIndex: q.opIndex,
    } as never);
    return Response.json(
      { ok: true, step: token0 ? 2 : 1, instance: INSTANCE, secretMode: secretMode(), opIndex: q.opIndex, lots, outcome: r.outcome, guardError: r.guardError?.name ?? null, sandboxTxId: r.sandboxTxId, nextToken: r.token },
      { headers: hdr },
    );
  } catch (e) {
    return Response.json({ ok: false, error: String((e as Error).message).slice(0, 200) }, { status: 400, headers: hdr });
  }
}
