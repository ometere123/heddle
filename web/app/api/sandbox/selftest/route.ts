import { createSession, quote, execute, resetSession } from '@/lib/sandbox/service';
import { getEngine } from '@/lib/sandbox/engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Deployed smoke test: runs a fixed guest sequence through the real service layer on this deployment
 * (fresh transactions in LiteSVM) and reports the measured verdicts. Read-only for callers: it takes no input,
 * signs nothing public and touches no network. Provenance `litesvm-local`.
 */
export async function GET(): Promise<Response> {
  const t0 = Date.now();
  const steps: Record<string, unknown>[] = [];
  try {
    const engine = await getEngine();
    let s = createSession(engine, { mode: 'guest' });
    let token = s.token;
    const run = (label: string, lots: number, conditionId: string, limits?: { min?: string; max?: string }) => {
      const base = { token, strategyId: 'sol-hedge', conditionId, lots };
      const q = quote(engine, base as never);
      if (!('limits' in q)) throw new Error('quote failed');
      const r = execute(engine, {
        ...base,
        minUsdcAtoms: limits?.min ?? q.suggested.minUsdcAtoms,
        maxCostAtoms: limits?.max ?? q.suggested.maxCostAtoms,
        opIndex: s.state.opIndex,
      } as never);
      token = r.token;
      s = { ...s, state: r.state } as typeof s;
      steps.push({
        label, lots, conditionId, outcome: r.outcome, guardError: r.guardError?.name ?? null,
        sandboxTxId: r.sandboxTxId, computeUnits: r.computeUnits,
        deltas: r.deltas, actualCostAtoms: r.actualCostAtoms, provenance: r.provenance, ms: r.timingsMs.total,
      });
    };
    run('cost-bound-too-tight-rejected', 200, 'none', { max: '1' });
    run('min-proceeds-too-high-rejected', 200, 'none', { min: '999999999999' });
    run('thin-book-partial-fill-rejected', 400, 'thin-book');
    run('valid-400', 400, 'none');
    run('second-op-200-on-resulting-state', 200, 'none');
    const fresh = resetSession(engine, { token });
    steps.push({ label: 'reset', opIndex: fresh.state.opIndex });
    return Response.json({ ok: true, totalMs: Date.now() - t0, steps }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return Response.json({ ok: false, error: String((e as Error).message), steps }, { status: 500 });
  }
}
