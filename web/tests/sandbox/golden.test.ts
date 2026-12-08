import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Bundle, SandboxWorld } from '@/lib/sandbox/litesvm-engine';

const root = join(process.cwd(), '..', 'sandbox');
const data = join(process.cwd(), 'sandbox-data');
const ready = existsSync(join(root, 'world.json')) && existsSync(join(data, 'programs', 'jupiter_v6.so'));

interface Case {
  id: string; condition: string; lots: number; limitSet: string;
  limits: { minOut: number; maxCost: number; capTicks: number };
  reviewed: { equityA: number; perpLots: number; usdcAtoms: number; walletLamports: number };
  before: { equityA: number; perpLots: number; usdcAtoms: number; walletLamports: number };
  after: { equityA: number; perpLots: number; usdcAtoms: number; walletLamports: number };
  outcome: { ok: boolean; guardError: string | null; guardErrorCode: number | null; computeUnits: number; receipt: Record<string, number | string> | null; preRecord: Record<string, number> | null };
}

describe.skipIf(!ready)('sandbox engine vs Rust harness golden results', () => {
  const golden = ready ? (JSON.parse(readFileSync(join(root, 'golden.json'), 'utf8')) as { cases: Case[]; quotes: { lots: number; out0: number; cost0: number }[] }) : { cases: [], quotes: [] };
  const bundle = ready ? new Bundle(root, join(data, 'programs'), join(data, 'heddle_guard.so')) : (null as never);

  it('replays every golden case with the same user inputs and reaches the same outcome', () => {
    expect(golden.cases.length).toBe(80);
    const diffs: string[] = [];
    for (const c of golden.cases) {
      const w = new SandboxWorld(bundle);
      const q = golden.quotes.find((x) => x.lots === c.lots)!;
      // user inputs: quantity, minimum USDC, maximum cost, the condition that lands after review, plus the judge-only stale authorisations
      const r = w.execute({
        strategyId: 'sol-hedge', conditionId: c.condition, lots: c.lots, minUsdcAtoms: BigInt(c.limits.minOut), maxCostAtoms: BigInt(c.limits.maxCost),
        adversarial: c.limitSet === 'expired' ? 'expired' : c.limitSet === 'stale_spot' ? 'stale_spot' : undefined,
      });
      void q;
      const got = { ok: r.ok, err: r.guardError?.name ?? null, code: r.guardError?.code ?? null };
      const want = { ok: c.outcome.ok, err: c.outcome.guardError, code: c.outcome.guardErrorCode };
      if (JSON.stringify(got) !== JSON.stringify(want)) diffs.push(`${c.id}: got ${JSON.stringify(got)} want ${JSON.stringify(want)} ${r.failureText ?? ''}`);
      else if (c.outcome.ok) {
        const a = r.after;
        if (a.perpLots !== String(c.after.perpLots) || a.usdcAtoms !== String(c.after.usdcAtoms) || a.equityAtoms !== String(c.after.equityA) || a.walletLamports !== String(c.after.walletLamports)) diffs.push(`${c.id}: after ${JSON.stringify(a)} want ${JSON.stringify(c.after)}`);
        if (r.receipt?.equityAfter !== String(c.outcome.receipt!.equityAfter)) diffs.push(`${c.id}: receipt equity`);
      } else if (r.after.perpLots !== String(c.reviewed.perpLots) || r.after.walletLamports !== String(c.reviewed.walletLamports - 5000) || r.after.equityAtoms !== String(c.reviewed.equityA)) diffs.push(`${c.id}: revert changed the reviewed state (only the 5,000 lamport fee may be charged)`);
      if (r.computeUnits !== String(c.outcome.computeUnits)) diffs.push(`${c.id}: CU ${r.computeUnits} vs ${c.outcome.computeUnits}`);
    }
    expect(diffs).toEqual([]);
  }, 600_000);
});
