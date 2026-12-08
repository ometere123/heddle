'use client';
import { useState, type FormEvent } from 'react';
import { PortfolioResponse, type PortfolioOkT, type SubT } from '@/lib/live-contract';
import { isSolanaAddress } from '@/lib/base58';
import { fmtLots, fmtSol, fmtUsdc, minBig } from '@/lib/format';
import { ProvChip, NumTag } from './Chips';
import { Icon } from './Icon';
import { Fig } from './Ledger';
import { WalletBar, type Picked } from './WalletBar';

type State = { s: 'idle' } | { s: 'invalid' } | { s: 'loading' } | { s: 'unavailable'; why: string } | { s: 'error'; message: string } | { s: 'ok'; data: PortfolioOkT };

const unavailable = <span className="muted">unavailable (not zero)</span>;
const sol = (v: bigint | null) => (v === null ? unavailable : <>{fmtSol(v)} SOL</>);

/** Read-only look at a real wallet. Nothing here can sign or send a transaction. */
export function LiveView() {
  const [addr, setAddr] = useState('');
  const [st, setSt] = useState<State>({ s: 'idle' });
  const [picked, setPicked] = useState<Picked | null>(null);

  const load = async (a: string) => {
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
  const submit = (ev: FormEvent) => { ev.preventDefault(); void load(addr.trim()); };
  const onWallet = (p: Picked | null) => { setPicked(p); if (p) { setAddr(p.address); void load(p.address); } else setSt({ s: 'idle' }); };

  const d = st.s === 'ok' ? st.data : null;
  return (
    <div className="stack">
      <div className="callout callout--warn sticky-note" role="note">
        <Icon name="lock" />
        <span><strong>Execution is disabled on mainnet.</strong> This page only reads public data. It never asks for a signature and cannot send a transaction.</span>
      </div>
      <section className="card stack" aria-label="Choose a wallet">
        <WalletBar onAddress={onWallet} />
        <form className="stack" onSubmit={submit} noValidate>
          <label htmlFor="live-addr" style={{ display: 'block' }}><strong>Or paste any address</strong></label>
          <input id="live-addr" className="input" inputMode="text" autoComplete="off" spellCheck={false} placeholder="Solana address" value={addr} onChange={(e) => setAddr(e.target.value)} aria-invalid={st.s === 'invalid'} aria-describedby="live-msg" />
          <div><button type="submit" className="btn" disabled={st.s === 'loading'}>{st.s === 'loading' ? 'Reading…' : 'Read this wallet'}</button></div>
          <p id="live-msg" role="status" className="muted small">
            {st.s === 'invalid' ? 'That is not a valid Solana address (32 bytes, base58).' : st.s === 'loading' ? 'Reading public mainnet data…' : picked ? `Using ${picked.wallet}'s public address.` : 'Guest mode: no wallet needed. The address is sent to this site’s read-only service only.'}
          </p>
        </form>
      </section>
      {st.s === 'unavailable' ? <p className="callout callout--info" role="status"><Icon name="info" /><span><strong>Not available here.</strong> {st.why} The sandbox and the proof do not depend on it.</span></p> : null}
      {st.s === 'error' ? <p className="callout callout--bad" role="alert"><Icon name="warn" /><span>{st.message}</span></p> : null}
      {d ? <Result d={d} /> : null}
    </div>
  );
}

function Result({ d }: { d: PortfolioOkT }) {
  const subs = d.phoenix?.subaccounts ?? null;
  return (
    <>
      <section className="card card--woven stack" aria-label="Wallet read">
        <p className="row"><ProvChip kind="mainnet" /><span className="faint">RPC slot {d.freshness.rpc_slot?.toLocaleString('en-US') ?? 'n/a'} · Phoenix slot {d.freshness.phoenix_slot?.toLocaleString('en-US') ?? 'n/a'} · {d.fetched_at}{d.freshness.cache_age_ms > 0 ? ` (cached ${Math.round(d.freshness.cache_age_ms / 1000)} s)` : ''}</span></p>
        <dl className="ledger">
          <Fig label="SOL in the wallet" tag="actual">{sol(d.spot.sol_lamports)}</Fig>
          <Fig label="Wrapped SOL" note="Listed, not sold by an unwind">{sol(d.spot.wsol_atoms)}</Fig>
          <Fig label="USDC">{d.spot.usdc_atoms === null ? unavailable : <>{fmtUsdc(d.spot.usdc_atoms)} USDC</>}</Fig>
          <Fig label="Phoenix SOL-PERP market">{d.market ? `${d.market.status}; 1 lot = ${fmtSol(d.market.atoms_per_lot)} SOL` : unavailable}</Fig>
        </dl>
        {d.warnings.map((w) => <p key={w} className="muted small">{w}</p>)}
      </section>
      {d.phoenix === null ? <p className="callout callout--warn" role="status"><Icon name="warn" /><span><strong>Phoenix positions unavailable.</strong> The perp side is unknown, so no exposure or eligibility is shown.</span></p> : null}
      {subs && subs.length === 0 ? <p className="callout callout--info"><Icon name="info" /><span>Phoenix reported no subaccounts for this address.</span></p> : null}
      {subs?.map((s) => <Sub key={s.subaccount} d={d} s={s} />)}
    </>
  );
}

function Sub({ d, s }: { d: PortfolioOkT; s: SubT }) {
  const [q, setQ] = useState('');
  const atomsPerLot = d.market?.atoms_per_lot ?? null;
  const ex = s.exposure;
  const maxLots = ex && atomsPerLot ? minBig(ex.matched_atoms, ex.spot_atoms) / atomsPerLot : null;
  const lots = /^\d{1,9}$/.test(q) ? BigInt(q) : null;
  const ok = lots !== null && lots > 0n && maxLots !== null && lots <= maxLots;
  return (
    <section className="card stack subcard" aria-label={`Phoenix subaccount ${s.subaccount}`}>
      <h2 className="h3">Phoenix subaccount {s.subaccount}</h2>
      <dl className="ledger">
        <Fig label="SOL-PERP position">{fmtLots(s.sol_perp_lots)} lots{atomsPerLot ? ` (${fmtSol(s.sol_perp_lots * atomsPerLot, { sign: true })} SOL)` : ''}</Fig>
        {s.other_positions.map((o) => <Fig key={o.symbol} label={`${o.symbol} position`}>{fmtLots(o.lots)} lots</Fig>)}
        <Fig label="Resting orders">{s.resting_orders}</Fig>
        {ex ? (
          <>
            <Fig label="Net SOL exposure" note="Native SOL plus the perp">{fmtSol(ex.net_atoms, { sign: true })} SOL</Fig>
            <Fig label="Matched hedge" note="The most an unwind could touch">{fmtSol(ex.matched_atoms)} SOL</Fig>
            <Fig label="Unmatched spot">{fmtSol(ex.unmatched_spot_atoms)} SOL</Fig>
          </>
        ) : <Fig label="Exposure">{unavailable}</Fig>}
      </dl>
      {s.eligible === false ? <div className="callout callout--warn" role="note"><Icon name="warn" /><div><strong>Not supported yet</strong>{s.reasons.map((r) => <p key={r.code}><strong>{r.title}.</strong> {r.detail}</p>)}</div></div> : null}
      {s.eligible === true && ex && atomsPerLot && maxLots !== null ? (
        <div className="explore">
          <h3 className="h4">Explore a hypothetical unwind</h3>
          <label htmlFor={`q-${s.subaccount}`}>Lots to reduce (at most {maxLots.toString()})</label>
          <input id={`q-${s.subaccount}`} className="input" inputMode="numeric" autoComplete="off" placeholder="e.g. 100" value={q} onChange={(e) => setQ(e.target.value.trim())} aria-invalid={q !== '' && !ok} />
          {ok && lots !== null ? (
            <div className="explore__out" aria-live="polite">
              <p className="row"><span className="tag tag--estimate">Hypothetical</span><span className="muted small">Exact arithmetic on the numbers above. No price, no transaction.</span></p>
              <dl className="ledger">
                <Fig label="Spot SOL after">{fmtSol(BigInt(ex.spot_atoms) - lots * atomsPerLot)} SOL</Fig>
                <Fig label="Perp after">{fmtLots(s.sol_perp_lots + lots)} lots</Fig>
                <Fig label="Net exposure after">{fmtSol(ex.net_atoms, { sign: true })} SOL (unchanged by construction)</Fig>
              </dl>
              <p className="row"><NumTag kind="notenforced" /><span className="muted small">Indicative proceeds need a live route quote, which this page does not fetch. Nothing here is enforceable: execution is disabled on mainnet. The enforceable version runs in the sandbox and is proven on the <a href="/proof">proof</a> page.</span></p>
            </div>
          ) : q !== '' ? <p className="muted small" role="status">Enter a whole number from 1 to {maxLots.toString()}.</p> : null}
        </div>
      ) : null}
    </section>
  );
}
