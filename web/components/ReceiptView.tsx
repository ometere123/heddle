import Link from 'next/link';
import type { Evidence, LaneResult, PortfolioState, Scenario } from '@/lib/evidence';
import { fmtExact } from '@/lib/format';
import { logsUrl } from '@/lib/evidence';
import { HEDDLE_LANE } from '@/lib/evidence';
import { describeTxError, fmtTickPrice, laneName, outcomeWord, verdictInfo } from '@/lib/evidence-view';
import { fmtLamportsAsSol, fmtLots, fmtSol, fmtUsdc, shortHex } from '@/lib/format';
import { generateSwatch } from '@/lib/swatch';
import { swatchInputFor } from '@/lib/verify';
import { CopyButton } from './CopyButton';
import { ProvChip } from './Chips';
import { Icon } from './Icon';
import { VerdictBadge } from './LaneCard';
import { SwatchSvg } from './Swatch';
import { VerifyPanel } from './VerifyPanel';
import { Fig } from './Ledger';
import { NumTag } from './Chips';

function Shift({ before, after, fmt }: { before: bigint; after: bigint; fmt: (v: bigint) => string }) {
  return (
    <span className="shift">
      <span className="shift__from num">{fmt(before)}</span>
      <Icon name="arrow-right" />
      <span className={`num${before !== after ? ' shift__changed' : ''}`}>{fmt(after)}</span>
    </span>
  );
}

function StateRows({ b, a }: { b: PortfolioState; a: PortfolioState }) {
  const sol = (v: bigint) => fmtSol(v, { sign: false });
  const solS = (v: bigint) => fmtSol(v, { sign: true });
  return (
    <dl className="ledger">
      <div className="ledger__row"><dt>Spot SOL</dt><dd><Shift before={b.spot_atoms} after={a.spot_atoms} fmt={sol} /></dd></div>
      <div className="ledger__row">
        <dt>Phoenix SOL-PERP</dt>
        <dd><Shift before={b.perp_atoms} after={a.perp_atoms} fmt={solS} /></dd>
        <div className="ledger__meta">{fmtLots(b.perp_lots)} → {fmtLots(a.perp_lots)} lots</div>
      </div>
      <div className="ledger__row"><dt>Net SOL exposure</dt><dd><Shift before={b.exposure_atoms} after={a.exposure_atoms} fmt={solS} /></dd></div>
      {b.other_perp_lots !== 0n || a.other_perp_lots !== 0n ? (
        <div className="ledger__row"><dt>Other Phoenix markets</dt><dd><Shift before={b.other_perp_lots} after={a.other_perp_lots} fmt={(v) => `${fmtLots(v)} lots`} /></dd></div>
      ) : null}
      <div className="ledger__row"><dt>USDC in the wallet</dt><dd><Shift before={b.quote_atoms} after={a.quote_atoms} fmt={(v) => fmtUsdc(v)} /></dd></div>
      <div className="ledger__row"><dt>Venue collateral (inside Phoenix, not spendable)</dt><dd><Shift before={b.venue_collateral_atoms} after={a.venue_collateral_atoms} fmt={(v) => fmtUsdc(v)} /></dd></div>
    </dl>
  );
}

/** One recorded result, in full: outcome first, then what was approved, what moved, what the guard checked, the receipt. */
export function ReceiptView({ evidence: e, scenario: sc, result: r, heading: H = 'h2' }: { evidence: Evidence; scenario: Scenario; result: LaneResult; heading?: 'h1' | 'h2' | 'h3' }) {
  const na = r.outcome === 'not_applicable';
  const v = verdictInfo(r.verdict);
  const c = sc.conditions;
  const isC = r.lane === HEDDLE_LANE;
  const tag = isC ? 'enforced' : 'notenforced';
  const sw = generateSwatch(swatchInputFor(sc, r, c.sell_atoms));
  const eco = r.economics;
  const failedCheck = r.constraints.find((x) => x.status === 'fail');
  const failedLabel = failedCheck ? e.constraint_catalog.find((d) => d.id === failedCheck.id)?.label : undefined;
  const rc = r.receipt?.decoded;
  const bLane = r.lane.startsWith('B');
  return (
    <article className="rcpt" aria-labelledby={`rcpt-h-${sc.id}-${r.lane}`}>
      <header className="rcpt__head">
        {na ? null : <SwatchSvg swatch={sw} verdictLabel={v.label} size={96} />}
        <div className="rcpt__title">
          <p className="eyebrow">Lane {r.lane} · {laneName(e, r.lane)} · {sc.title}</p>
          <H id={`rcpt-h-${sc.id}-${r.lane}`} className="rcpt__h">{r.headline}</H>
          <p className="lane__meta">
            <VerdictBadge verdict={r.verdict} />
            <span className="faint">{outcomeWord(r)}</span>
          </p>
          <div className="chip-row"><ProvChip kind="actual" /><ProvChip kind="recorded" /></div>
        </div>
      </header>

      <p className="rcpt__plain">{sc.plain}</p>
      {sc.note ? <p className="callout callout--info" role="note"><Icon name="info" /><span><strong>Honest note.</strong> {sc.note}</span></p> : null}

      <h3 className="ledger-h">What you approved</h3>
      <dl className="ledger">
        <Fig label="Spot SOL sold" tag={tag}><span className="num">{fmtSol(c.sell_atoms)} SOL</span></Fig>
        <Fig label="SOL-PERP short reduced" tag={tag}><span className="num">{fmtLots(c.reduce_lots)} lots</span></Fig>
        <Fig label="Remaining after (spot · perp)" tag={tag}><span className="num">{fmtSol(c.approved_spot_after_atoms)} SOL · {fmtLots(c.approved_perp_after_lots)} lots</span></Fig>
        <Fig label="Minimum USDC in your wallet" tag={tag}><span className="num">{fmtUsdc(c.min_usdc_atoms)} USDC</span></Fig>
        <Fig label="Maximum combined unwind cost" note="Spread and fees together" tag={tag}><span className="num">{fmtUsdc(c.max_cost_atoms)} USDC</span></Fig>
        <Fig label="Worst perp price" tag={tag}><span className="num">{fmtTickPrice(c.perp_price_limit_ticks)} / SOL</span></Fig>
      </dl>
      {isC ? null : <p className="muted small">Lane {r.lane} has no portfolio-level guard: these conditions are not checked by anything on-chain in this lane.</p>}

      <h3 className="ledger-h">What happened after the quote</h3>
      {sc.events.length > 0 ? <ul className="bullets">{sc.events.map((ev) => <li key={ev}>{ev}</li>)}</ul> : <p className="muted">Nothing was injected: the market is as quoted.</p>}
      <p className="muted small"><strong>Could this have been done correctly?</strong> {sc.oracle.valid_execution_exists ? 'Yes. ' : 'No. '}{sc.oracle.reason}.</p>
      {bLane ? <p className="muted small"><strong>Lane B limits:</strong> {sc.b_config.label} (minimum swap output {fmtUsdc(sc.b_config.spot_min_out_atoms)} USDC, perp price cap {fmtTickPrice(sc.b_config.perp_cap_ticks)}, minimum fill {fmtLots(sc.b_config.perp_min_fill_lots)} lots).</p> : null}

      {na ? null : (
        <>
          <h3 className="ledger-h">What moved</h3>
          <StateRows b={r.before} a={r.after} />
          <h3 className="ledger-h">Money and fees</h3>
          <dl className="ledger">
            <Fig label="USDC received" note="In your wallet, spendable" tag="actual"><span className="num">{fmtUsdc(eco.usdc_received_atoms)} USDC</span></Fig>
            <Fig label="Venue collateral remaining" note="Inside Phoenix, not spendable until withdrawn" tag="actual"><span className="num">{fmtUsdc(eco.venue_collateral_after_atoms)} USDC</span></Fig>
            <Fig label="Combined unwind cost" tag="actual" meta={eco.cost_atoms === null ? <span>None: both legs did not execute exactly as approved.</span> : <span>Equity before − after, against a {fmtUsdc(c.max_cost_atoms)} limit.</span>}>
              <span className="num">{eco.cost_atoms === null ? 'n/a' : `${fmtUsdc(eco.cost_atoms, { dp: 6 })} USDC`}</span>
            </Fig>
            <Fig label="Network fee" note="Paid in SOL, outside the USDC cost" tag="actual" meta={<span>{r.outcome === 'reverted' ? 'A reverted transaction still pays it.' : ''}</span>}><span className="num">{fmtLamportsAsSol(eco.network_fee_lamports)} SOL</span></Fig>
          </dl>
        </>
      )}

      {r.constraints.length > 0 ? (
        <>
          <h3 className="ledger-h">What the guard checked</h3>
          {failedCheck ? <p className="callout callout--good" role="note"><Icon name="shield" /><span><strong>Refused at “{failedCheck.id}”: {failedLabel}.</strong> The first failing check stops the transaction, so nothing moved.</span></p> : null}
          <ol className="checks">
            {r.constraints.map((k) => {
              const def = e.constraint_catalog.find((d) => d.id === k.id);
              return (
                <li key={k.id} className={`check check--${k.status}`}>
                  <span className="check__mark" aria-hidden="true"><Icon name={k.status === 'pass' ? 'check' : k.status === 'fail' ? 'cross' : 'dash'} /></span>
                  <span>
                    <span className="sr-only">{k.status === 'pass' ? 'Passed: ' : k.status === 'fail' ? 'Failed: ' : 'Not reached: '}</span>
                    {def?.label ?? k.id}
                  </span>
                </li>
              );
            })}
          </ol>
        </>
      ) : null}

      {r.txs.length > 0 ? (
        <>
          <h3 className="ledger-h">Transactions</h3>
          <ul className="list-plain txs">
            {r.txs.map((t) => {
              const f = t.error ? describeTxError(e, t.error) : null;
              return (
                <li key={t.logs_file} className="tx">
                  <div className="tx__top">
                    <strong>{t.label}</strong>
                    <span className={`verdict verdict--${t.ok ? 'good' : 'bad'}`}>{t.ok ? 'Succeeded' : 'Failed'}</span>
                  </div>
                  {f && t.error ? <p className="tx__err"><strong>{f.title}</strong> (code {t.error.code ?? 'n/a'}). {f.detail}</p> : null}
                  <p className="tx__meta num">
                    {t.compute_units.toLocaleString('en-US')} compute units · {t.tx_bytes} bytes · fee {t.fee_lamports.toLocaleString('en-US')} lamports ·{' '}
                    <a href={logsUrl(t.logs_file)} target="_blank" rel="noopener noreferrer">program log ({t.log_lines} lines)</a>
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}

      {r.receipt && rc ? (
        <>
          <h3 className="ledger-h">The guard’s receipt <NumTag kind="enforced" /></h3>
          <p className="muted small">The guard writes a fixed 192-byte record inside the transaction; its SHA-256 identifies this result. It echoes the bounds it enforced: equity may fall at most {fmtUsdc(rc.equity_before_max - rc.equity_after_min, { dp: 6 })} USDC (that is the cost limit) and at least {fmtUsdc(rc.quote_min_out)} USDC must arrive.</p>
          <p className="hash"><code className="break">{r.receipt.sha256}</code> <CopyButton text={r.receipt.sha256} /></p>
          <details className="disclose">
            <summary>Receipt bytes and decoded fields{r.pre_record ? ', and the Pre record' : ''}</summary>
            <div className="disclose__body">
              <pre className="hex break" aria-label="Receipt bytes in hexadecimal">{r.receipt.hex.match(/.{1,64}/g)?.join('\n')}</pre>
              <dl className="kv">{Object.entries(rc).map(([k, val]) => <div key={k}><dt>{k}</dt><dd className="num">{String(val)}</dd></div>)}</dl>
              {r.pre_record ? (
                <>
                  <p className="muted small">Pre record (HDDLPRE1, 96 bytes): what the guard measured before the legs ran.</p>
                  <pre className="hex break" aria-label="Pre record bytes in hexadecimal">{r.pre_record.hex.match(/.{1,64}/g)?.join('\n')}</pre>
                </>
              ) : null}
            </div>
          </details>
        </>
      ) : r.pre_record ? (
        <p className="muted small">The guard measured the account before the legs ran (Pre record, {fmtExact(r.pre_record.equity, 6)} USDC equity) and then refused, so no receipt exists.</p>
      ) : null}

      {na ? null : <VerifyPanel evidence={e} scenario={sc} result={r} />}

      <details className="disclose">
        <summary>How this situation was produced</summary>
        <div className="disclose__body">
          <p>{sc.technical}</p>
          <p className="muted small">Scenario <code>{sc.id}</code> · group {sc.group} · option <code>{sc.option}</code>{na ? '' : <> · swatch <code>{shortHex(sw.digest, 10, 6)}</code></>}</p>
        </div>
      </details>
      <p className="rcpt__foot"><Link href={`/receipt/${sc.id}/${r.lane}`}>Permalink to this result</Link> · <Link href="/proof">Back to the matrix</Link></p>
    </article>
  );
}
