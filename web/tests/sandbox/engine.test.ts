import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Bundle, LiteSvmEngine } from '@/lib/sandbox/litesvm-engine';
import { createSession, execute, quote } from '@/lib/sandbox/service';
import { b58encode } from '@/lib/sandbox/b58';

const root = join(process.cwd(), '..', 'sandbox');
const data = join(process.cwd(), 'sandbox-data');
const ready = existsSync(join(root, 'world.json')) && existsSync(join(data, 'programs', 'jupiter_v6.so'));

describe.skipIf(!ready)('sandbox service on the real LiteSVM engine', () => {
  const engine = ready ? new LiteSvmEngine(new Bundle(root, join(data, 'programs'), join(data, 'heddle_guard.so'))) : (null as never);

  it('guest: quote -> commit 400 lots, then a second quote/commit of 200 lots; invariant E preserved', () => {
    const s = createSession(engine, { mode: 'guest' });
    const q = quote(engine, { token: s.token, strategyId: 'sol-hedge', conditionId: 'none', lots: 400 });
    expect(q.wouldCommit).toBe(true);
    expect(q.expectedAfter.perpLots).toBe('-350');
    const r = execute(engine, { token: s.token, strategyId: 'sol-hedge', conditionId: 'none', lots: 400, opIndex: 0, minUsdcAtoms: q.suggested.minUsdcAtoms, maxCostAtoms: q.suggested.maxCostAtoms });
    expect(r.outcome).toBe('committed');
    expect(r.provenance).toBe('litesvm-local');
    expect(r.receipt!.exposureBefore).toBe(r.receipt!.exposureAfter);
    expect(r.after.perpLots).toBe(q.expectedAfter.perpLots);
    expect(r.after.usdcAtoms).toBe(q.expectedProceedsAtoms);
    expect(r.actualCostAtoms).toBe(q.expectedCostAtoms);
    const q2 = quote(engine, { token: r.token, strategyId: 'sol-hedge', conditionId: 'none', lots: 200 });
    expect(q2.wouldCommit).toBe(true);
    const r2 = execute(engine, { token: r.token, strategyId: 'sol-hedge', conditionId: 'none', lots: 200, opIndex: 1, minUsdcAtoms: q2.suggested.minUsdcAtoms, maxCostAtoms: q2.suggested.maxCostAtoms });
    expect(r2.outcome).toBe('committed');
    expect(r2.after.perpLots).toBe('-150');
    expect(r2.state.history.map((h) => h.outcome)).toEqual(['committed', 'committed']);
  }, 60_000);

  it('adverse: thin book (partial fill) reverts atomically with the spot leg unchanged apart from the fee', () => {
    const s = createSession(engine, { mode: 'guest' });
    const q = quote(engine, { token: s.token, strategyId: 'sol-hedge', conditionId: 'thin-book', lots: 400 });
    const r = execute(engine, { token: s.token, strategyId: 'sol-hedge', conditionId: 'thin-book', lots: 400, opIndex: 0, minUsdcAtoms: q.suggested.minUsdcAtoms, maxCostAtoms: q.suggested.maxCostAtoms });
    expect(r.outcome).toBe('reverted');
    expect(r.guardError?.name).toBe('PerpDeltaMismatch');
    expect(r.deltas.perpLots).toBe('0');
    expect(r.deltas.usdcAtoms).toBe('0');
    expect(r.deltas.spotLamports).toBe('-5000');
    expect(r.state.opIndex).toBe(1);
  }, 60_000);

  it('wallet mode requires a valid signMessage authorisation bound to the exact inputs', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const wallet = b58encode(new Uint8Array((publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(12)));
    const s = createSession(engine, { mode: 'wallet', wallet });
    const q = quote(engine, { token: s.token, strategyId: 'sol-hedge', conditionId: 'none', lots: 200 });
    const a = q.authorisation!;
    const body = { token: s.token, strategyId: 'sol-hedge', conditionId: 'none', lots: 200, opIndex: 0, minUsdcAtoms: q.limits.minUsdcAtoms, maxCostAtoms: q.limits.maxCostAtoms };
    const auth = { signatureB64: sign(null, Buffer.from(a.message), privateKey).toString('base64'), nonce: a.nonce, expiresAt: a.expiresAt };
    expect(() => execute(engine, { ...body, maxCostAtoms: String(BigInt(q.limits.maxCostAtoms) + 1n), authorisation: auth })).toThrow(/Signature does not match/);
    expect(execute(engine, { ...body, authorisation: auth }).outcome).toBe('committed');
  }, 60_000);
});
