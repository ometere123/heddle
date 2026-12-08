/** Minimal Wallet Standard client (no dependency). Connect only: this build never asks a wallet to sign a transaction. */
export interface WsAccount { address: string; chains: readonly string[]; features: readonly string[] }
interface WsFeatures {
  'standard:connect'?: { connect(input?: { silent?: boolean }): Promise<{ accounts: readonly WsAccount[] }> };
  'standard:disconnect'?: { disconnect(): Promise<void> };
  'solana:signMessage'?: { signMessage(...inputs: Array<{ account: WsAccount; message: Uint8Array }>): Promise<Array<{ signedMessage: Uint8Array; signature: Uint8Array }>> };
  'standard:events'?: { on(event: 'change', cb: (p: { accounts?: readonly WsAccount[] }) => void): () => void };
}
export interface WsWallet { name: string; icon: string; chains: readonly string[]; accounts: readonly WsAccount[]; features: WsFeatures & Record<string, unknown> }

export type Network = 'mainnet' | 'devnet' | 'testnet' | 'localnet' | 'unknown';
export function networkOf(chains: readonly string[]): Network {
  const c = chains.find((x) => x.startsWith('solana:'));
  if (!c) return 'unknown';
  if (c === 'solana:mainnet') return 'mainnet';
  if (c === 'solana:devnet') return 'devnet';
  if (c === 'solana:testnet') return 'testnet';
  if (c === 'solana:localnet') return 'localnet';
  return 'unknown';
}
/** Wallet Standard reports chains a wallet account supports, not the one currently selected: say so rather than guess. */
export const supportsSolana = (w: WsWallet): boolean => w.chains.some((c) => c.startsWith('solana:')) && !!w.features['standard:connect'];

type Listener = (wallets: WsWallet[]) => void;
const wallets: WsWallet[] = [];
const listeners = new Set<Listener>();
let started = false;

export function subscribeWallets(cb: Listener): () => void {
  if (typeof window === 'undefined') return () => {};
  if (!started) {
    started = true;
    const register = (...ws: WsWallet[]) => {
      for (const w of ws) if (!wallets.some((x) => x.name === w.name)) wallets.push(w);
      listeners.forEach((l) => l([...wallets]));
      return () => {};
    };
    window.addEventListener('wallet-standard:register-wallet', (ev) => {
      const cb2 = (ev as unknown as { detail?: (api: { register: typeof register }) => void }).detail;
      if (typeof cb2 === 'function') cb2({ register });
    });
    try { window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register } })); } catch { /* ignore */ }
  }
  listeners.add(cb);
  cb([...wallets]);
  return () => { listeners.delete(cb); };
}

export type ConnectError = 'rejected' | 'unsupported' | 'failed';
export function classifyConnectError(e: unknown): ConnectError {
  const code = (e as { code?: number } | null)?.code;
  const msg = String((e as { message?: string } | null)?.message ?? e).toLowerCase();
  if (code === 4001 || /reject|denied|declin|cancel/.test(msg)) return 'rejected';
  return 'failed';
}

/** Asks the wallet to sign a UTF-8 message. This authorises a sandbox operation only; it never signs a transaction. */
export async function signUtf8(w: WsWallet, a: WsAccount, message: string): Promise<Uint8Array> {
  const f = w.features['solana:signMessage'];
  if (!f) throw Object.assign(new Error('This wallet cannot sign messages.'), { code: 'unsupported' });
  const bytes = new TextEncoder().encode(message);
  const [r] = await f.signMessage({ account: a, message: bytes });
  if (!r || r.signedMessage.length !== bytes.length || r.signedMessage.some((v, i) => v !== bytes[i])) throw new Error('The wallet signed different bytes than were shown.');
  return r.signature;
}
