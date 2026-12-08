import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import type { Balances } from '@/lib/sandbox/contract';
import type { Engine, EngineWorld } from '@/lib/sandbox/engine-types';
import { createSession, execute, quote, resetSession, SandboxError } from '@/lib/sandbox/service';
import { b58encode } from '@/lib/sandbox/b58';

const bal = (n: number): Balances => ({ spotLamports: String(n), walletLamports: '0', wsolAtaLamports: '0', usdcAtoms: '0', perpLots: '0', collateralAtoms: '0', quoteBasisAtoms: '0', fundingAtoms: '0', equityAtoms: '0', exposureAtoms: '0' });
const stub: Engine = {
  conditions: () => [{ id: 'calm', label: 'Calm', description: '', adverse: false }, { id: 'moved', label: 'Moved', description: '', adverse: true }],
  strategies: () => [{ id: 'sol', label: 'SOL', lotsOptions: [200, 400] }],
  signer: () => 'Signer',
  hasBaseWorld: (id) => id === 'base',
  defaultBaseWorld: () => 'base',
  replay: (_b, ops): EngineWorld => ({
    history: () => [],
    balances: () => bal(ops.length),
    quote: () => ({ limits: { spotSellAtoms: '1', perpReduceLots: '1', minUsdcAtoms: '5', maxCostAtoms: '6', perpPriceLimitTicks: '1', validUntilSlot: '1' }, suggested: { minUsdcAtoms: '5', maxCostAtoms: '6' }, expectedAfter: bal(9), expectedProceedsAtoms: '1', expectedCostAtoms: '1', wouldCommit: true }),
    execute: (i) => ({ ok: i.adversarial === undefined, sandboxTxId: 'tx', guardError: null, failureText: null, computeUnits: '1', txBytes: 1, logs: [], preRecord: null, receipt: null, before: bal(ops.length), after: bal(ops.length + 1), timingsMs: { build: 0, execute: 0 } }),
  }),
};

describe('sandbox service (stub engine)', () => {
  it('guest flow, replay protection and reset', () => {
    const s = createSession(stub, { mode: 'guest' });
    const body = { token: s.token, strategyId: 'sol', conditionId: 'calm', lots: 200, minUsdcAtoms: '5', maxCostAtoms: '6', opIndex: 0 };
    const r = execute(stub, body);
    expect(r.outcome).toBe('committed');
    expect(r.state.opIndex).toBe(1);
    // state lives in the token: the successor token only accepts the next index
    expect(() => execute(stub, { ...body, token: r.token })).toThrow(/already used/);
    const r2 = execute(stub, { ...body, token: r.token, opIndex: 1, adversarial: 'expired' });
    expect(r2.outcome).toBe('reverted');
    expect(r2.state.opIndex).toBe(2);
    expect(resetSession(stub, { token: r2.token }).state.opIndex).toBe(0);
  });
  it('validates inputs', () => {
    const s = createSession(stub, { mode: 'guest' });
    expect(() => quote(stub, { token: s.token, strategyId: 'sol', conditionId: 'calm', lots: 300 })).toThrow(SandboxError);
    expect(() => quote(stub, { token: s.token, strategyId: 'nope', conditionId: 'calm', lots: 200 })).toThrow(/unsupported/i);
    expect(() => quote(stub, { token: 'x.y', strategyId: 'sol', conditionId: 'calm', lots: 200 })).toThrow(/invalid/);
  });
  it('wallet mode: valid signature executes; altered / expired / missing are rejected', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const wallet = b58encode(new Uint8Array((publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(12)));
    const s = createSession(stub, { mode: 'wallet', wallet });
    const q = quote(stub, { token: s.token, strategyId: 'sol', conditionId: 'calm', lots: 400 });
    const a = q.authorisation!;
    const sig = sign(null, Buffer.from(a.message), privateKey).toString('base64');
    const base = { token: s.token, strategyId: 'sol', conditionId: 'calm', lots: 400, minUsdcAtoms: '5', maxCostAtoms: '6', opIndex: 0 };
    const auth = { signatureB64: sig, nonce: a.nonce, expiresAt: a.expiresAt };
    expect(() => execute(stub, base)).toThrow(/requires/);
    expect(() => execute(stub, { ...base, lots: 200, authorisation: auth })).toThrow(/Signature does not match/);
    expect(() => execute(stub, { ...base, maxCostAtoms: '7', authorisation: auth })).toThrow(/Signature does not match/);
    expect(() => execute(stub, { ...base, authorisation: auth }, a.expiresAt + 1)).toThrow(/expired/);
    expect(execute(stub, { ...base, authorisation: auth }).outcome).toBe('committed');
  });
});
