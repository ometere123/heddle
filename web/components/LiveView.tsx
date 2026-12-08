'use client';
import { useState, type FormEvent } from 'react';
import { PortfolioResponse, type PortfolioOkT } from '@/lib/live-contract';
import { isSolanaAddress } from '@/lib/base58';
import { fmtLamportsAsSol, fmtLots, fmtSol, fmtUsdc } from '@/lib/format';
import { classifyStrategy } from '@/lib/strategy';
import { ProvChip } from './Chips';
import { Icon } from './Icon';
import { Fig } from './Ledger';

type State = { s: 'idle' } | { s: 'invalid' } | { s: 'loading' } | { s: 'unavailable'; why: string } | { s: 'error'; message: string } | { s: 'ok'; data: PortfolioOkT };

/** Read-only look at a real wallet. Nothing here can sign or send a transaction. */
export function LiveView({ atomsPerLot }: { atomsPerLot: bigint }) {
  const [addr, setAddr] = useState('');
  const [st, setSt] = useState<State>({ s: 'idle' });

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    const a = addr.trim();
    if (!isSolanaAddress(a)) return setSt({ s: 'invalid' });
    setSt({ s: 'loading' });
    try {
      const res = await fetch(`/api/portfolio?address=${encodeURIComponent(a)}`, { headers: { accept: 'application/json' } });
      if (res.status === 404) return setSt({ s: 'unavailable', why: 'The read-only data service is not part of this deployment.' });
      const json: unknown = await res.json().catch(() => null);
      const parsed = PortfolioResponse.safeParse(json);
      if (!parsed.success) return setSt({ s: 'error', message: 'The service answered with data this page does not understand.' });
      if (!parsed.data.ok) return setSt({ s: 'error', message: parsed.data.error.message });
      setSt({ s: 'ok', data: parsed.data });
    } catch {
      setSt({ s: 'unavailable', why: 'The read-only data service could not be reached.' });
    }
  };

  const d = st.s === 'ok' ? st.data : null;
  const strategy = d
    ? classifyStrategy({ spotAtoms: d.spot.sol_lamports + d.spot.wsol_atoms, perpLots: d.perp.sol_perp_base_lots ?? 0n, atomsPerLot, otherPerpLots: 0n, restingOrders: null })
    : null;

  return (
    <div className="stack">
      <div className="callout callout--warn sticky-note" role="note">
        <Icon name="lock" />
        <span><strong>Execution is disabled on mainnet.</strong> This page only reads public data. It never asks for a signature and cannot send a transaction.</span>
      </div>
      <form className="card stack" onSubmit={(e) => void submit(e)} noValidate>
        <label htmlFor="live-addr" style={{ display: "block" }}><strong>Wallet address</strong></label>
        <input id="live-addr" className="input" inputMode="text" autoComplete="off" spellCheck={false} placeholder="Paste a Solana address" value={addr} onChange={(e) => setAddr(e.target.value)} aria-invalid={st.s === 'invalid'} aria-describedby="live-msg" />
        <div><button type="submit" className="btn" disabled={st.s === 'loading'}>{st.s === 'loading' ? 'Reading…' : 'Read this wallet'}</button></div>
        <p id="live-msg" role="status" className="muted small">
          {st.s === 'invalid' ? 'That is not a valid Solana address (32 bytes, base58).' : st.s === 'loading' ? 'Reading public mainnet data…' : 'Public data only. Your address is sent to this site’s read-only service and nowhere else.'}
        </p>
      </form>
      {st.s === 'unavailable' ? <p className="callout callout--info" role="status"><Icon name="info" /><span><strong>Not available here.</strong> {st.why} The sandbox and the proof do not depend on it.</span></p> : null}
      {st.s === 'error' ? <p className="callout callout--bad" role="alert"><Icon name="warn" /><span>{st.message}</span></p> : null}
      {d && strategy ? (
        <section className="card card--woven stack" aria-label="Wallet read">
          <p className="row"><ProvChip kind="mainnet" /><span className="faint">slot {d.slot.toLocaleString('en-US')} · {d.fetched_at}</span></p>
          <dl className="ledger">
            <Fig label="SOL in the wallet">{fmtSol(d.spot.sol_lamports)} SOL</Fig>
            <Fig label="Wrapped SOL">{fmtSol(d.spot.wsol_atoms)} SOL</Fig>
            <Fig label="USDC">{fmtUsdc(d.spot.usdc_atoms)} USDC</Fig>
            <Fig label="Phoenix SOL-PERP" meta={d.perp.notes.map((n) => <span key={n}>{n} </span>)}>{d.perp.found ? `${fmtLots(d.perp.sol_perp_base_lots ?? 0n)} lots` : 'none found'}</Fig>
            <Fig label="Net SOL exposure">{fmtSol(d.exposure.net_atoms, { sign: true })} SOL</Fig>
            <Fig label="Matched hedge" note="The most an unwind could ever touch">{fmtSol(d.exposure.matched_atoms)} SOL</Fig>
            <Fig label="Unmatched">{fmtSol(d.exposure.unmatched_atoms)} SOL</Fig>
          </dl>
          {strategy.supported ? (
            <p className="callout callout--info"><Icon name="info" /><span>This looks like a hedge Heddle could unwind. Execution on mainnet is disabled, so this is a read only.</span></p>
          ) : (
            <div className="callout callout--warn" role="note"><Icon name="warn" /><div><strong>Not supported yet</strong>{strategy.reasons.map((r) => <p key={r.code}><strong>{r.title}.</strong> {r.detail}</p>)}</div></div>
          )}
          {d.warnings.map((w) => <p key={w} className="muted small">{w}</p>)}
          <p className="muted small">Network fees are paid in SOL ({fmtLamportsAsSol(5000n)} SOL is typical).</p>
        </section>
      ) : null}
    </div>
  );
}
