'use client';
import { useEffect, useRef, useState } from 'react';
import { classifyConnectError, networkOf, subscribeWallets, supportsSolana, type WsAccount, type WsWallet } from '@/lib/wallet-standard';
import { shortKey } from '@/lib/format';

export interface Picked { address: string; wallet: string; network: ReturnType<typeof networkOf>; w: WsWallet; account: WsAccount }

/** Optional. Exploring never needs a wallet. Connecting only reveals a public address; nothing is signed. */
export function WalletBar({ onAddress }: { onAddress: (p: Picked | null) => void }) {
  const [wallets, setWallets] = useState<WsWallet[]>([]);
  const [active, setActive] = useState<{ w: WsWallet; a: WsAccount } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const off = useRef<null | (() => void)>(null);
  const cb = useRef(onAddress);
  useEffect(() => { cb.current = onAddress; });
  useEffect(() => subscribeWallets((ws) => setWallets(ws.filter(supportsSolana))), []);
  useEffect(() => () => off.current?.(), []);

  const pick = (w: WsWallet, a: WsAccount | undefined) => {
    if (!a) { setActive(null); cb.current(null); return; }
    setActive({ w, a });
    cb.current({ address: a.address, wallet: w.name, network: networkOf(a.chains), w, account: a });
  };

  const connect = async (w: WsWallet) => {
    setMsg(null);
    try {
      const r = await w.features['standard:connect']!.connect();
      off.current?.();
      off.current = w.features['standard:events']?.on('change', (p) => { if (p.accounts) pick(w, p.accounts[0]); }) ?? null;
      pick(w, r.accounts[0]);
      if (!r.accounts[0]) setMsg('The wallet connected but shared no account.');
    } catch (e) {
      setMsg(classifyConnectError(e) === 'rejected' ? 'Connection declined in the wallet. Nothing happened; you can keep exploring as a guest.' : 'The wallet could not connect. You can paste an address instead.');
    }
  };
  const disconnect = async () => {
    off.current?.(); off.current = null;
    try { await active?.w.features['standard:disconnect']?.disconnect(); } catch { /* wallet may not implement it */ }
    setActive(null); setMsg(null); cb.current(null);
  };

  const net = active ? networkOf(active.a.chains) : null;
  return (
    <div className="stack wallet" aria-label="Wallet">
      {active ? (
        <div className="row wallet__row">
          <span><strong>{active.w.name}</strong> <code>{shortKey(active.a.address, 4)}</code></span>
          <button type="button" className="btn btn--quiet" onClick={() => void disconnect()}>Disconnect</button>
        </div>
      ) : wallets.length > 0 ? (
        <div className="row wallet__row">
          {wallets.map((w) => <button key={w.name} type="button" className="btn btn--quiet" onClick={() => void connect(w)}>Connect {w.name}</button>)}
        </div>
      ) : (
        <p className="muted small">No browser wallet found. On a phone, open this page inside your wallet app’s browser to connect, or paste an address below. You can explore as a guest.</p>
      )}
      {net && net !== 'mainnet' ? <p className="muted small" role="status">This wallet account lists {net}, not mainnet, among its chains. Mainnet data is read for its address regardless; nothing is signed.</p> : null}
      {net === 'mainnet' ? <p className="muted small">Wallet Standard lists the chains an account supports, not which one is selected. Heddle does not sign on mainnet either way.</p> : null}
      {msg ? <p className="callout callout--info" role="status">{msg}</p> : null}
    </div>
  );
}
