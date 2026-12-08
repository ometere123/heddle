import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { newSession, rateLimit, signSession, verifySession } from '@/lib/sandbox/session';
import { authMessage, verifyWalletSignature } from '@/lib/sandbox/auth';
import { b58encode } from '@/lib/sandbox/b58';

describe('session tokens', () => {
  it('round-trips and detects tampering / expiry', () => {
    const p = newSession('base-a', null, 1000);
    const t = signSession(p);
    expect(verifySession(t, 2000).ok).toBe(true);
    const [body, mac] = t.split('.');
    const evil = Buffer.from(JSON.stringify({ ...p, ops: [] , baseWorld: 'base-b' })).toString('base64url');
    expect(verifySession(`${evil}.${mac}`, 2000)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifySession(`${body}.AAAA`, 2000).ok).toBe(false);
    expect(verifySession(t, p.exp + 1)).toEqual({ ok: false, reason: 'expired' });
    expect(verifySession('nonsense', 1).ok).toBe(false);
  });
  it('rate limits per ip', () => {
    for (let i = 0; i < 3; i++) expect(rateLimit('t-ip', 3, 1000, 5000)).toBe(true);
    expect(rateLimit('t-ip', 3, 1000, 5001)).toBe(false);
    expect(rateLimit('t-ip', 3, 1000, 7000)).toBe(true);
  });
});

describe('wallet authorisation', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(12);
  const wallet = b58encode(new Uint8Array(raw));
  const f = { sessionId: 's1', opIndex: 0, strategyId: 'sol-hedge', lots: 400, minUsdcAtoms: '237000000', maxCostAtoms: '5000000', conditionId: 'calm', nonce: 'n1', expiresAt: 9e12 };
  const sig = (m: string) => sign(null, Buffer.from(m), privateKey).toString('base64');
  it('accepts a valid signature and rejects altered messages', () => {
    const m = authMessage(f);
    expect(m.startsWith('Heddle sandbox authorisation v1')).toBe(true);
    expect(verifyWalletSignature(wallet, m, sig(m))).toBe(true);
    expect(verifyWalletSignature(wallet, authMessage({ ...f, lots: 200 }), sig(m))).toBe(false);
    expect(verifyWalletSignature(wallet, authMessage({ ...f, opIndex: 1 }), sig(m))).toBe(false);
    expect(verifyWalletSignature(wallet.slice(1) + 'z', m, sig(m))).toBe(false);
    expect(verifyWalletSignature(wallet, m, 'AAAA')).toBe(false);
  });
});
