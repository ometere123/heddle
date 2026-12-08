/**
 * Wallet authorisation. A wallet `signMessage` ed25519 signature over a domain-separated, human-readable message
 * authorises ONE sandbox operation. It does NOT sign the transaction: the disclosed sandbox signer signs the LiteSVM tx.
 */
import { createPublicKey, verify } from 'node:crypto';
import { base58Decode } from '../base58.ts';

export const AUTH_DOMAIN = 'Heddle sandbox authorisation v1';

export interface AuthFields {
  sessionId: string;
  opIndex: number;
  strategyId: string;
  lots: number;
  minUsdcAtoms: string;
  maxCostAtoms: string;
  conditionId: string;
  nonce: string;
  expiresAt: number; // unix ms
}

export function authMessage(f: AuthFields): string {
  return [
    AUTH_DOMAIN,
    'This signature authorises ONE simulated operation in the Heddle sandbox. It signs no transaction and moves no funds.',
    `Session: ${f.sessionId}`,
    `Operation index: ${f.opIndex}`,
    `Strategy: ${f.strategyId}`,
    `Reduce quantity (lots): ${f.lots}`,
    `Minimum USDC received (atoms): ${f.minUsdcAtoms}`,
    `Maximum combined cost (atoms): ${f.maxCostAtoms}`,
    `Market condition: ${f.conditionId}`,
    `Nonce: ${f.nonce}`,
    `Expires at (unix ms): ${f.expiresAt}`,
  ].join('\n');
}

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** Verify an ed25519 signature by `wallet` (base58 public key) over the exact message string. */
export function verifyWalletSignature(wallet: string, message: string, signatureB64: string): boolean {
  try {
    const pk = base58Decode(wallet);
    if (!pk || pk.length !== 32) return false;
    const sig = Buffer.from(signatureB64, 'base64');
    if (sig.length !== 64) return false;
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(pk)]), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(message, 'utf8'), key, sig);
  } catch {
    return false;
  }
}
