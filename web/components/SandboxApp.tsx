'use client';
import { useState } from 'react';
import type { ApiError, ExecuteResponse, QuoteResponse, SessionResponse } from '@/lib/sandbox/contract';
import { signUtf8 } from '@/lib/wallet-standard';
import { fmtLots, fmtSol, fmtUsdc } from '@/lib/format';
import { NumTag, ProvChip } from './Chips';
import { Fig } from './Ledger';
import { Icon } from './Icon';
import { WalletBar, type Picked } from './WalletBar';

const STEPS = ['Choose guest or wallet', 'Open a session', 'Pick the position to reduce', 'Pick the market at review', 'Get a quote', 'Set your two limits', 'Review final positions', 'Authorise', 'Execute', 'Read the guard verdict', 'Inspect the receipt', 'Reset and repeat'];

async function post<T>(url: string, body: unknown): Promise<T | ApiError> {
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await r.json()) as T | ApiError;
  } catch {
    return { ok: false, error: { code: 'engine_unavailable', message: 'The sandbox service could not be reached.' } };
  }
}
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const big = (s: string) => BigInt(s);

export function SandboxApp() {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [sess, setSess] = useState<SessionResponse | null>(null);
  const [token, setToken] = useState('');
  const [strategyId, setStrategy] = useState('');
  const [lots, setLots] = useState(0);
  const [cond, setCond] = useState('');
  const [minU, setMinU] = useState('');
  const [maxC, setMaxC] = useState('');
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [res, setRes] = useState<ExecuteResponse | null>(null);
  const [execCond, setExecCond] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const step = res ? 10 : quote ? 7 : sess ? 3 : 1;
  const fail = (e: ApiError) => { setErr(e.error.message); setBusy(false); };

  const open = async () => {
    setBusy(true); setErr(null); setQuote(null); setRes(null);
    const r = await post<SessionResponse>('/api/sandbox/session', picked ? { mode: 'wallet', wallet: picked.address } : { mode: 'guest' });
    if (!r.ok) return fail(r);
    setSess(r); setToken(r.token); setStrategy(r.strategies[0]?.id ?? ''); setLots(r.strategies[0]?.lotsOptions[0] ?? 0); setCond(r.conditions.find((c) => !c.adverse)?.id ?? r.conditions[0]?.id ?? ''); setExecCond(''); setBusy(false);
  };
  const doQuote = async (keepLimits: boolean) => {
    setBusy(true); setErr(null); setRes(null);
    const r = await post<QuoteResponse>('/api/sandbox/quote', { token, strategyId, conditionId: cond, lots, ...(keepLimits && minU && maxC ? { minUsdcAtoms: minU, maxCostAtoms: maxC } : {}) });
    if (!r.ok) return fail(r);
    setQuote(r); setMinU(r.limits.minUsdcAtoms); setMaxC(r.limits.maxCostAtoms); setBusy(false);
  };
  const execute = async () => {
    if (!quote) return;
    setBusy(true); setErr(null);
    let authorisation: { signatureB64: string; nonce: string; expiresAt: number } | undefined;
    if (quote.authorisation) {
      if (!picked) return fail({ ok: false, error: { code: 'auth_required', message: 'Connect the wallet again to authorise.' } });
      try { authorisation = { signatureB64: b64(await signUtf8(picked.w, picked.account, quote.authorisation.message)), nonce: quote.authorisation.nonce, expiresAt: quote.authorisation.expiresAt }; }
      catch (e) { setBusy(false); setErr(/reject|denied|declin|cancel/i.test(String((e as Error)?.message)) || (e as { code?: number })?.code === 4001 ? 'Signature declined in the wallet. Nothing was executed.' : 'The wallet could not sign the message. Nothing was executed.'); return; }
    }
    const r = await post<ExecuteResponse>('/api/sandbox/execute', { token, strategyId, conditionId: cond, lots, minUsdcAtoms: minU, maxCostAtoms: maxC, opIndex: quote.opIndex, ...(execCond && execCond !== cond ? { executeConditionId: execCond } : {}), ...(authorisation ? { authorisation } : {}) });
    if (!r.ok) return fail(r);
    setRes(r); setToken(r.token); setBusy(false);
  };
  const reset = async () => {
    setBusy(true);
    const r = await post<SessionResponse>('/api/sandbox/reset', { token });
    if (!r.ok) return fail(r);
    setSess(r); setToken(r.token); setQuote(null); setRes(null); setErr(null); setBusy(false);
  };

  const strat = sess?.strategies.find((x) => x.id === strategyId);
  return (
    <div className="stack">
      <div className="callout callout--info sticky-note" role="note"><Icon name="info" /><span><ProvChip kind="sandbox" /> {sess?.disclosure.statement ?? 'Each run builds a fresh transaction and executes it inside LiteSVM on the server against the real guard and program binaries. No real funds; no public-cluster transaction.'}</span></div>
      <ol className="stepper" aria-label="Sandbox lifecycle">{STEPS.map((t, i) => <li key={t} aria-current={i + 1 === step ? 'step' : undefined} className={i + 1 < step ? 'is-done' : ''}>{t}</li>)}</ol>
      {err ? <p className="callout callout--bad" role="alert"><Icon name="warn" /><span>{err}</span></p> : null}

      {!sess ? (
        <section className="card stack" aria-label="Start">
          <h2 className="h3">1. Guest or wallet</h2>
          <p className="muted">No wallet is needed. With a wallet, you sign a short text message to authorise each simulated run. That signature signs no transaction.</p>
          <WalletBar onAddress={setPicked} />
          <div><button className="btn" disabled={busy} onClick={() => void open()}>{busy ? 'Opening…' : picked ? `Open session as ${picked.wallet}` : 'Open a guest session'}</button></div>
        </section>
      ) : (
        <section className="card stack" aria-label="Plan">
          <h2 className="h3">3. Your position and the market</h2>
          <p className="muted small">{sess.state.guest ? 'Guest session' : 'Wallet session'} · operation {sess.state.opIndex + 1} of {sess.state.maxOps}</p>
          <dl className="ledger">
            <Fig label="Spot SOL">{fmtSol(big(sess.state.balances.spotLamports))} SOL</Fig>
            <Fig label="SOL-PERP">{fmtLots(big(sess.state.balances.perpLots))} lots</Fig>
            <Fig label="USDC in wallet">{fmtUsdc(big(sess.state.balances.usdcAtoms))} USDC</Fig>
            <Fig label="Net exposure">{fmtSol(big(sess.state.balances.exposureAtoms), { sign: true })} SOL</Fig>
          </dl>
          <label htmlFor="sb-lots"><strong>Reduce by (lots; 1 lot = 0.01 SOL)</strong></label>
          <select id="sb-lots" className="input" value={lots} onChange={(e) => { setLots(Number(e.target.value)); setQuote(null); setRes(null); }}>{strat?.lotsOptions.map((l) => <option key={l} value={l}>{l} lots ({fmtSol(BigInt(l) * 10_000_000n)} SOL)</option>)}</select>
          <label htmlFor="sb-cond"><strong>Market at review</strong></label>
          <select id="sb-cond" className="input" value={cond} onChange={(e) => { setCond(e.target.value); setQuote(null); setRes(null); }}>{sess.conditions.filter((c) => !c.adverse).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>
          <div className="row"><button className="btn" disabled={busy || lots === 0} onClick={() => void doQuote(false)}>{busy && !quote ? 'Quoting…' : 'Get a quote'}</button><button className="btn btn--quiet" disabled={busy} onClick={() => void reset()}>Reset sandbox</button></div>
        </section>
      )}

      {quote ? (
        <section className="card card--woven stack" aria-label="Review">
          <h2 className="h3">6. Review, then authorise</h2>
          <dl className="ledger">
            <Fig label="Spot sold" tag="enforced">{fmtSol(big(quote.limits.spotSellAtoms))} SOL</Fig>
            <Fig label="Perp reduced" tag="enforced">{quote.limits.perpReduceLots} lots</Fig>
            <Fig label="Spot after" tag="enforced">{fmtSol(big(quote.expectedAfter.spotLamports))} SOL</Fig>
            <Fig label="Perp after" tag="enforced">{fmtLots(big(quote.expectedAfter.perpLots))} lots</Fig>
            <Fig label="Expected proceeds" tag="estimate">{fmtUsdc(big(quote.expectedProceedsAtoms))} USDC</Fig>
            <Fig label="Expected combined cost" tag="estimate">{fmtUsdc(big(quote.expectedCostAtoms))} USDC</Fig>
          </dl>
          <label htmlFor="sb-min"><strong>Minimum USDC received</strong> <NumTag kind="enforced" /></label>
          <input id="sb-min" className="input" inputMode="numeric" value={minU} onChange={(e) => setMinU(e.target.value.trim())} aria-describedby="sb-min-h" />
          <p id="sb-min-h" className="muted small">Atoms (6 decimals): {/^\d+$/.test(minU) ? `${fmtUsdc(big(minU))} USDC` : 'enter a whole number'}</p>
          <label htmlFor="sb-max"><strong>Maximum combined cost</strong> <NumTag kind="enforced" /></label>
          <input id="sb-max" className="input" inputMode="numeric" value={maxC} onChange={(e) => setMaxC(e.target.value.trim())} aria-describedby="sb-max-h" />
          <p id="sb-max-h" className="muted small">Atoms: {/^\d+$/.test(maxC) ? `${fmtUsdc(big(maxC))} USDC` : 'enter a whole number'}. Changing a limit needs a fresh quote{quote.authorisation ? ' and a fresh signature' : ''}.</p>
          {!quote.wouldCommit ? <p className="callout callout--warn" role="note"><Icon name="warn" /><span>With these limits the guard would refuse this run. You can still run it to see the refusal.</span></p> : null}
          <div className="row">
            <button className="btn btn--quiet" disabled={busy} onClick={() => void doQuote(true)}>Re-quote with these limits</button>
            <button className="btn" disabled={busy || !/^\d+$/.test(minU) || !/^\d+$/.test(maxC) || minU !== quote.limits.minUsdcAtoms || maxC !== quote.limits.maxCostAtoms} onClick={() => void execute()}>{busy ? 'Working…' : quote.authorisation ? 'Sign and run in the sandbox' : 'Run in the sandbox'}</button>
          </div>
          <JudgeDrawer sess={sess} cond={cond} execCond={execCond} setExecCond={setExecCond} />
        </section>
      ) : null}

      {res ? <Result r={res} /> : null}
      {res ? <div><button className="btn btn--quiet" disabled={busy} onClick={() => void reset()}>12. Reset and try again</button></div> : null}
    </div>
  );
}

/** Judge-only: changes the market between review and execution to show the guard refusing. Kept apart from the ordinary flow. */
function JudgeDrawer({ sess, cond, execCond, setExecCond }: { sess: SessionResponse | null; cond: string; execCond: string; setExecCond: (v: string) => void }) {
  if (!sess) return null;
  return (
    <details className="disclose judge">
      <summary>Judge controls: change the market after review</summary>
      <div className="disclose__body stack">
        <p className="muted small">Not part of the normal flow. This runs your authorised request against a different market than the one you reviewed, to show the guard refusing.</p>
        <label htmlFor="sb-exec"><strong>Market at execution</strong></label>
        <select id="sb-exec" className="input" value={execCond || cond} onChange={(e) => setExecCond(e.target.value)}>{sess.conditions.map((c) => <option key={c.id} value={c.id}>{c.label}{c.adverse ? ' (adverse)' : ''}</option>)}</select>
      </div>
    </details>
  );
}

function Result({ r }: { r: ExecuteResponse }) {
  const ok = r.outcome === 'committed';
  return (
    <section className="card stack" aria-label="Result" aria-live="polite">
      <h2 className="h3">{ok ? 'Committed' : 'Refused: nothing changed'}</h2>
      <p className="row"><ProvChip kind="sandbox" /><span className="faint">LiteSVM id {r.sandboxTxId.slice(0, 12)}… (no explorer exists for it)</span></p>
      {r.guardError ? <p className="callout callout--warn" role="note"><Icon name="warn" /><span>The guard refused: <strong>{r.guardError.name}</strong> (code {r.guardError.code}).</span></p> : r.failureText ? <p className="callout callout--warn" role="note"><Icon name="warn" /><span>{r.failureText}</span></p> : null}
      <dl className="ledger">
        <Fig label="Spot change" tag="actual">{fmtSol(big(r.deltas.spotLamports), { sign: true })} SOL</Fig>
        <Fig label="Perp change" tag="actual">{fmtLots(big(r.deltas.perpLots), { sign: true })} lots</Fig>
        <Fig label="USDC received" tag="actual">{fmtUsdc(big(r.actualProceedsAtoms))} USDC</Fig>
        <Fig label="Combined cost" tag="actual">{fmtUsdc(big(r.actualCostAtoms), { sign: true })} USDC</Fig>
        <Fig label="Net exposure after" tag="actual">{fmtSol(big(r.after.exposureAtoms), { sign: true })} SOL</Fig>
      </dl>
      <details className="disclose"><summary>Receipt, pre-record and logs</summary><div className="disclose__body"><pre className="mono small" style={{ overflowX: 'auto' }}>{JSON.stringify({ preRecord: r.preRecord, receipt: r.receipt, computeUnits: r.computeUnits, txBytes: r.txBytes }, null, 2)}</pre><pre className="mono small" style={{ overflowX: 'auto' }}>{r.logs.join('\n')}</pre></div></details>
      <p className="muted small">{r.disclosure.statement}</p>
    </section>
  );
}
