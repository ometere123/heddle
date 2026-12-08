'use client';
import Link from 'next/link';
import { useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import type { Evidence } from '@/lib/evidence';
import { costEnforced, expectedAfter, fmtTickPrice, hasCheck, positionsOf, priceEnforced, proceedsEnforced, type CheckKind, type OptionRun, type Position } from '@/lib/evidence-view';
import { ONE_ACTION } from '@/lib/copy';
import { fmtBps, fmtLots, fmtSol, fmtUsdc, shortHex } from '@/lib/format';
import { STEP_IDS, STEP_TITLES, canAdvance, initialJourney, journeyReducer, type StepId } from '@/lib/journey';
import { classifyStrategy, UNSUPPORTED_CATALOG } from '@/lib/strategy';
import { generateSwatch } from '@/lib/swatch';
import { swatchInputFor } from '@/lib/verify';
import { ExactProvider, ExactSwitch, Lamports, Sol, Usdc } from './Amount';
import { NumTag, ProvChip, type TagKind } from './Chips';
import { HoldToWeave } from './HoldToWeave';
import { Icon } from './Icon';
import { Fig } from './Ledger';
import { NotRemoved } from './NotRemoved';
import { Strands } from './Strands';
import { SwatchSvg } from './Swatch';
import { VerifyPanel } from './VerifyPanel';

const SOL = (atoms: bigint) => Number(atoms) / 1e9;

interface Row {
  run: OptionRun;
  after: ReturnType<typeof expectedAfter>;
}

export function Journey({ evidence: e }: { evidence: Evidence }) {
  const [s, dispatch] = useReducer(journeyReducer, initialJourney);
  const loom = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const k = e.setup.atoms_per_lot;
  const positions = useMemo(() => positionsOf(e), [e]);
  const [posKey, setPosKey] = useState(positions[0]?.key ?? '');
  const position: Position | undefined = positions.find((p) => p.key === posKey) ?? positions[0];
  const initial = position?.state ?? e.setup.initial;
  const strategy = useMemo(() => classifyStrategy({ spotAtoms: initial.spot_atoms, perpLots: initial.perp_lots, atomsPerLot: k, otherPerpLots: initial.other_perp_lots }), [initial, k]);
  const rows: Row[] = useMemo(() => (position?.options ?? []).map((run) => ({ run, after: expectedAfter(initial, run.option, k) })), [position, initial, k]);
  const sel = rows.find((r) => r.run.option.id === s.optionId) ?? null;

  // Loom position follows the step: unwoven until the receipt. While holding, the hold drives --weave directly.
  useEffect(() => {
    loom.current?.style.setProperty('--weave', s.step === 5 ? '1' : '0');
    if (loom.current) loom.current.dataset.weaving = '';
  }, [s.step]);
  // Move focus to the new step's heading (keyboard and screen-reader users land where the content changed).
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    heading.current?.focus();
  }, [s.step]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const onProgress = (p: number, phase: 'holding' | 'released' | 'done') => {
    const el = loom.current;
    if (!el) return;
    el.dataset.weaving = phase === 'holding' ? 'live' : '';
    el.style.setProperty('--weave', String(p));
  };

  const spotNow = SOL(initial.spot_atoms);
  const perpNow = Math.abs(SOL(initial.perp_atoms));
  const spotTo = sel ? SOL(sel.after.spot_atoms) : spotNow;
  const perpTo = sel ? Math.abs(SOL(sel.after.perp_atoms)) : perpNow;
  const showTicks = sel !== null && s.step >= 2 && s.step <= 4;
  const unsupported = strategy.supported ? null : strategy.reasons;

  return (
    <ExactProvider>
      <div className="journey">
        <aside className="journey__rail" aria-label="Progress and your positions">
          <ol className="stepper" aria-label="Steps">
            {STEP_IDS.map((id) => (
              <li key={id} className={`stepper__item${id === s.step ? ' is-current' : ''}${id < s.step ? ' is-done' : ''}`} aria-current={id === s.step ? 'step' : undefined}>
                <span className="stepper__dot" aria-hidden="true">{id < s.step ? <Icon name="check" /> : id}</span>
                <span className="stepper__title">{STEP_TITLES[id]}</span>
                <span className="sr-only">{id < s.step ? ', done' : id === s.step ? ', current step' : ''}</span>
              </li>
            ))}
          </ol>
          <div className="loom" ref={loom} style={{ '--weave': 0 } as CSSProperties}>
            <Strands
              spot={{ from: spotNow, to: spotTo }}
              perp={{ from: perpNow, to: perpTo }}
              max={Math.max(spotNow, perpNow)}
              ticks={showTicks}
              compact
              label={`Two strands hang from one bar: spot SOL ${fmtSol(initial.spot_atoms)} and perp SOL ${fmtSol(initial.perp_atoms)}. Net exposure ${fmtSol(initial.exposure_atoms, { sign: true })} SOL.`}
            />
            <LoomReadout initial={initial} step={s.step} sel={sel} />
          </div>
        </aside>

        <div className="journey__main">
          <p className="journey__count" aria-hidden="true">
            Step {s.step} of 5 · {STEP_TITLES[s.step]}
          </p>
          {s.step === 1 ? <StepConfirm e={e} headingRef={heading} positions={positions} posKey={position?.key ?? ''} onPosition={(key) => { setPosKey(key); dispatch({ type: 'confirm', value: false }); }} confirmed={s.confirmed} onConfirm={(v) => dispatch({ type: 'confirm', value: v })} /> : null}
          {s.step === 2 ? <StepQuantity e={e} headingRef={heading} rows={rows} optionId={s.optionId} onChoose={(id) => dispatch({ type: 'choose', optionId: id })} /> : null}
          {s.step === 3 && sel ? <StepReview e={e} headingRef={heading} sel={sel} /> : null}
          {s.step === 4 && sel ? <StepAuthorise e={e} headingRef={heading} sel={sel} /> : null}
          {s.step === 5 && sel ? <StepReceipt e={e} headingRef={heading} sel={sel} /> : null}

          <div className="action-bar" role="region" aria-label="Actions">
            {s.step === 1 ? (
              <div className="action-bar__row">
                <button type="button" className="btn" disabled={!canAdvance(s) || unsupported !== null} onClick={() => dispatch({ type: 'next' })}>
                  Confirm and continue <Icon name="arrow-right" />
                </button>
              </div>
            ) : null}
            {s.step === 2 ? (
              <div className="action-bar__row">
                <button type="button" className="btn btn--ghost btn--back" onClick={() => dispatch({ type: 'back' })} aria-label="Back to step 1">
                  <Icon name="arrow-left" /> Back
                </button>
                <button type="button" className="btn" disabled={!canAdvance(s)} onClick={() => dispatch({ type: 'next' })}>
                  {canAdvance(s) ? 'Review' : 'Choose a quantity'} <Icon name="arrow-right" />
                </button>
              </div>
            ) : null}
            {s.step === 3 ? (
              <div className="action-bar__row">
                <button type="button" className="btn btn--ghost btn--back" onClick={() => dispatch({ type: 'back' })} aria-label="Back to step 2">
                  <Icon name="arrow-left" /> Back
                </button>
                <button type="button" className="btn" onClick={() => dispatch({ type: 'next' })}>
                  Continue to authorise <Icon name="arrow-right" />
                </button>
              </div>
            ) : null}
            {s.step === 4 ? (
              <div className="stack">
                <HoldToWeave
                  onProgress={onProgress}
                  onComplete={() => {
                    timer.current = setTimeout(() => dispatch({ type: 'authorised' }), 700);
                  }}
                  extra={
                    <button type="button" className="btn btn--quiet btn--sm" onClick={() => dispatch({ type: 'back' })}>
                      <Icon name="arrow-left" /> Back to review
                    </button>
                  }
                />
              </div>
            ) : null}
            {s.step === 5 ? (
              <div className="action-bar__row">
                <button type="button" className="btn btn--ghost" onClick={() => dispatch({ type: 'reset' })}>
                  <Icon name="retie" /> Reset the sandbox
                </button>
                <Link href="/proof" className="btn">
                  See the proof <Icon name="arrow-right" />
                </Link>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </ExactProvider>
  );
}

/* ------------------------------------------------------------------------------------------------ */

function LoomReadout({ initial: i, step, sel }: { initial: Position['state']; step: StepId; sel: Row | null }) {
  const showAfter = sel !== null && step >= 3;
  const a = sel?.after;
  const cell = (cls: string, label: string, before: bigint, after: bigint | undefined) => (
    <div className={`readout__cell ${cls}`}>
      <dt>{label}</dt>
      <dd className="num">
        {showAfter && after !== undefined ? (
          <>
            <span className="readout__from">{fmtSol(before)}</span>
            <Icon name="arrow-right" />
            <span>{fmtSol(after)}</span>
          </>
        ) : (
          fmtSol(before)
        )}
      </dd>
    </div>
  );
  return (
    <dl className="readout" aria-label="Positions in SOL">
      {cell('readout__cell--spot', 'Spot', i.spot_atoms, a?.spot_atoms)}
      {cell('readout__cell--perp', 'SOL-PERP', i.perp_atoms, a?.perp_atoms)}
      {cell('readout__cell--net', 'Net', i.exposure_atoms, a?.exposure_atoms)}
    </dl>
  );
}

type HeadingRef = RefObject<HTMLHeadingElement | null>;

function StepConfirm({ e, headingRef, positions, posKey, onPosition, confirmed, onConfirm }: { e: Evidence; headingRef: HeadingRef; positions: Position[]; posKey: string; onPosition: (key: string) => void; confirmed: boolean; onConfirm: (v: boolean) => void }) {
  const i = (positions.find((p) => p.key === posKey) ?? positions[0])?.state ?? e.setup.initial;
  const k = e.setup.atoms_per_lot;
  const st = classifyStrategy({ spotAtoms: i.spot_atoms, perpLots: i.perp_lots, atomsPerLot: k, otherPerpLots: i.other_perp_lots });
  return (
    <section className="card card--woven step" aria-labelledby="step-h">
      <h2 id="step-h" ref={headingRef} tabIndex={-1}>Is this one strategy?</h2>
      <p className="only-narrow lede-sm">{ONE_ACTION}</p>
      {st.supported ? (
        <>
          <p className="lede-sm">
            This sandbox portfolio holds spot SOL and one Phoenix SOL-PERP short. Confirm they are one hedge before anything can be reduced.
          </p>
          {positions.length > 1 ? (
            <fieldset className="options options--tight">
              <legend className="sr-only">Which recorded sandbox portfolio</legend>
              {positions.map((p, n) => (
                <label key={p.key} className={`option${p.key === posKey ? ' is-selected' : ''}`}>
                  <input type="radio" name="pos" value={p.key} checked={p.key === posKey} onChange={() => onPosition(p.key)} />
                  <span className="option__body">
                    <span className="option__title">Sandbox portfolio {n + 1}</span>
                    <span className="option__sub">{fmtSol(p.state.spot_atoms)} SOL spot · {fmtLots(p.state.perp_lots)} lots short · {p.options.map((o) => o.option.label).join(', ')}</span>
                  </span>
                  <span className="option__tick" aria-hidden="true"><Icon name="check" /></span>
                </label>
              ))}
            </fieldset>
          ) : null}
          <dl className="ledger">
            <div className="ledger__row">
              <dt>Spot SOL</dt>
              <dd><Sol atoms={st.spotAtoms} /> SOL</dd>
            </div>
            <div className="ledger__row">
              <dt>Phoenix SOL-PERP</dt>
              <dd><Sol atoms={st.perpAtoms} sign /> SOL</dd>
              <div className="ledger__meta">{fmtLots(i.perp_lots)} lots · 1 lot = {fmtSol(k)} SOL</div>
            </div>
            <div className="ledger__row">
              <dt>Matched: the hedged part</dt>
              <dd><Sol atoms={st.matchedAtoms} /> SOL</dd>
              <div className="ledger__meta">The most an unwind may touch.</div>
            </div>
            <div className="ledger__row">
              <dt>Not matched</dt>
              <dd><Sol atoms={st.unmatchedSpotAtoms} /> SOL</dd>
              <div className="ledger__meta">Stays yours. Heddle never sells or hedges it. Net exposure stays {fmtSol(st.netAtoms, { sign: true })} SOL.</div>
            </div>
          </dl>
          <p className="row"><ProvChip kind="sandbox" /><ProvChip kind="recorded" /><span className="faint">Mark price {e.setup.mark_price_usd} USD (recorded snapshot)</span></p>
          <label className="confirm">
            <input type="checkbox" checked={confirmed} onChange={(ev) => onConfirm(ev.target.checked)} />
            <span className="confirm__box" aria-hidden="true"><Icon name="check" /></span>
            <span>
              <strong>Yes, these two positions are one strategy.</strong> My spot SOL is the hedge for this SOL-PERP short.
            </span>
          </label>
          <p className="muted small">Heddle reduces only the matched part you confirm. It never assumes that every holding and every short belong together, and it never resizes your whole portfolio.</p>
        </>
      ) : (
        <div className="callout callout--warn" role="alert">
          <Icon name="warn" />
          <div>
            <strong>Not supported yet</strong>
            {st.reasons.map((r) => (
              <p key={r.code}><strong>{r.title}.</strong> {r.detail}</p>
            ))}
            <p>Heddle offers no action for this portfolio.</p>
          </div>
        </div>
      )}
      <details className="disclose">
        <summary>Not supported yet</summary>
        <div className="disclose__body">
          <p>Heddle shows no action, and says why, when any of these is true:</p>
          <ul className="bullets">
            {UNSUPPORTED_CATALOG.map((r) => (
              <li key={r.code}><strong>{r.title}.</strong> {r.detail}</li>
            ))}
          </ul>
        </div>
      </details>
    </section>
  );
}

function StepQuantity({ e, headingRef, rows, optionId, onChoose }: { e: Evidence; headingRef: HeadingRef; rows: Row[]; optionId: string | null; onChoose: (id: string) => void }) {
  const k = e.setup.atoms_per_lot;
  return (
    <section className="card card--woven step" aria-labelledby="step-h">
      <h2 id="step-h" ref={headingRef} tabIndex={-1}>How much of the hedge?</h2>
      <p className="lede-sm">Choose the exact amount of the matched hedge to reduce. The same amount comes off spot and off the perp short.</p>
      <fieldset className="options">
        <legend className="sr-only">Quantity to reduce</legend>
        {rows.map(({ run: { option: o }, after }) => (
          <label key={o.id} className={`option${optionId === o.id ? ' is-selected' : ''}`}>
            <input type="radio" name="qty" value={o.id} checked={optionId === o.id} onChange={() => onChoose(o.id)} />
            <span className="option__body">
              <span className="option__title">{o.label}</span>
              <span className="option__qty num">{fmtSol(o.sell_atoms)} SOL</span>
              <span className="option__sub">
                {fmtLots(o.reduce_lots)} Phoenix lots · 1 lot = {fmtSol(k)} SOL
                <br />
                You keep {fmtSol(after.spot_atoms)} SOL spot and a {fmtSol(after.perp_atoms)} SOL short. Net stays {fmtSol(after.exposure_atoms, { sign: true })}.
              </span>
            </span>
            <span className="option__tick" aria-hidden="true"><Icon name="check" /></span>
          </label>
        ))}
      </fieldset>
      <p className="muted small">
        Only whole Phoenix lots can be traded, so only amounts that can be represented exactly are offered. These sizes are the ones executed and recorded for this sandbox.
      </p>
    </section>
  );
}

function StepReview({ e, headingRef, sel }: { e: Evidence; headingRef: HeadingRef; sel: Row }) {
  const { run, after } = sel;
  const { option: o, scenario: sc, result: res } = run;
  const c = sc.conditions;
  const i = res.before;
  const q = e.setup.quote;
  const tagFor = (kind: CheckKind): TagKind => (hasCheck(e, kind) ? 'enforced' : 'notenforced');
  const costOn = costEnforced(e);
  const proof = (_id: string) => <Link href="/proof">See the recorded proof</Link>;
  return (
    <section className="card card--woven step" aria-labelledby="step-h">
      <div className="step__top">
        <h2 id="step-h" ref={headingRef} tabIndex={-1}>Review: reduce {fmtSol(o.sell_atoms)} SOL</h2>
        <ExactSwitch />
      </div>
      <p className="lede-sm">
        Sell {fmtSol(o.sell_atoms)} SOL of spot for USDC and reduce your SOL-PERP short by {fmtLots(o.reduce_lots)} lots, in one transaction. Both happen, within your limits, or neither does.
      </p>

      <h3 className="ledger-h">Your positions</h3>
      <dl className="ledger">
        <Fig label="Spot SOL" tag={tagFor('spot')}>
          <span className="shift"><span className="shift__from"><Sol atoms={i.spot_atoms} /></span> <Icon name="arrow-right" /> <Sol atoms={after.spot_atoms} /></span>
        </Fig>
        <Fig label="Phoenix SOL-PERP" tag={tagFor('perp')} meta={<span>{fmtLots(i.perp_lots)} → {fmtLots(after.perp_lots)} lots</span>}>
          <span className="shift"><span className="shift__from"><Sol atoms={i.perp_atoms} sign /></span> <Icon name="arrow-right" /> <Sol atoms={after.perp_atoms} sign /></span>
        </Fig>
        <Fig label={<>Net SOL exposure <strong className="unchanged">unchanged</strong></>} tag={tagFor('exposure')} meta={<span>spot + perp, before and after</span>}>
          <span className="shift"><span className="shift__from"><Sol atoms={i.exposure_atoms} sign /></span> <Icon name="arrow-right" /> <Sol atoms={after.exposure_atoms} sign /></span>
        </Fig>
      </dl>

      <h3 className="ledger-h">Your limits</h3>
      <dl className="ledger">
        <Fig label="Minimum USDC you will receive" tag={proceedsEnforced(e) ? 'enforced' : 'notenforced'} meta={<span>If less arrives, everything reverts.</span>}>
          <Usdc atoms={c.min_usdc_atoms} /> USDC
        </Fig>
        <Fig label="Expected USDC from the quote" tag="estimate" meta={<span>Jupiter route snapshot. Not a promise.</span>}>
          <Usdc atoms={q.usdc_out_atoms} /> USDC
        </Fig>
        <Fig
          label="Maximum combined unwind cost"
          note="Spread and trading fees together"
          tag={costOn ? 'enforced' : 'notenforced'}
          meta={<span>{fmtBps(c.max_cost_atoms, q.usdc_out_atoms)} bps of the {fmtUsdc(q.usdc_out_atoms)} USDC unwound. {proof('')}</span>}
        >
          <Usdc atoms={c.max_cost_atoms} /> USDC
        </Fig>
        <Fig label="Expected combined cost" note={`Quote plus ${fmtUsdc(q.headroom_atoms)} USDC headroom you allow for movement`} tag="estimate">
          <Usdc atoms={q.cost_atoms} /> USDC
        </Fig>
        <Fig label="Worst perp price" tag={priceEnforced(e) ? 'enforced' : 'notenforced'} meta={<span>The order may not be priced worse than this.</span>}>
          <span className="num">{fmtTickPrice(c.perp_price_limit_ticks)}</span> / SOL
        </Fig>
      </dl>

      <h3 className="ledger-h">Money and fees</h3>
      <dl className="ledger">
        <Fig label="Venue collateral now (inside Phoenix)" tag="estimate" meta={<span>Stays at Phoenix. Not spendable until withdrawn.</span>}>
          <Usdc atoms={i.venue_collateral_atoms} /> USDC
        </Fig>
        <Fig label="Network fee" note="Paid in SOL. Not part of the USDC cost limit." tag="estimate" meta={<span>A failed transaction can still cost this fee.</span>}>
          <Lamports lamports={res.economics.network_fee_lamports} />
        </Fig>
      </dl>
      <p className="row"><ProvChip kind="sandbox" /><ProvChip kind="recorded" /></p>
    </section>
  );
}

function GuardChecks({ e }: { e: Evidence }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (ref.current && window.matchMedia('(min-width: 60rem)').matches) ref.current.open = true;
  }, []);
  return (
    <details className="disclose" ref={ref}>
      <summary>The {e.constraint_catalog.length} checks, in the order the guard runs them</summary>
      <div className="disclose__body">
        <ol className="guard-list">
          {e.constraint_catalog.map((c) => (
            <li key={c.id}>{c.label}</li>
          ))}
        </ol>
      </div>
    </details>
  );
}

function StepAuthorise({ e, headingRef, sel }: { e: Evidence; headingRef: HeadingRef; sel: Row }) {
  const o = sel.run.option;
  return (
    <section className="card card--woven step" aria-labelledby="step-h">
      <h2 id="step-h" ref={headingRef} tabIndex={-1}>Authorise one transaction</h2>
      <p className="lede-sm">
        Selling {fmtSol(o.sell_atoms)} SOL and reducing the short by {fmtLots(o.reduce_lots)} lots are bound together. Heddle’s guard checks, inside the same transaction, that:
      </p>
      <GuardChecks e={e} />
      <p className="muted">If any check fails the whole transaction reverts and nothing moves. You can still pay the network fee.</p>
      <div className="callout callout--info">
        <Icon name="info" />
        <div>
          <strong>Sandbox</strong>
          This replays a real recorded execution. No wallet is connected, no funds are used, and mainnet signing is disabled. Hold the bar below to weave both legs, or let go to cancel.
        </div>
      </div>
    </section>
  );
}

function StepReceipt({ e, headingRef, sel }: { e: Evidence; headingRef: HeadingRef; sel: Row }) {
  const { option: o, scenario: sc, result: res } = sel.run;
  const [copied, setCopied] = useState(false);
  const c = sc.conditions;
  const eco = res.economics;
  const costOn = costEnforced(e);
  const ok = res.outcome === 'committed';
  const sw = generateSwatch(swatchInputFor(sc, res, o.sell_atoms));
  const a = res.after;
  const b = res.before;
  const sold = -res.delta.spot_atoms;
  const lotsMoved = res.delta.perp_atoms / e.setup.atoms_per_lot;
  const wantLots = b.perp_lots < 0n ? c.reduce_lots : -c.reduce_lots;
  const got = eco.usdc_received_atoms;
  const hash = res.receipt?.sha256 ?? null;
  const verdictOk = res.verdict === 'correct_commit';
  return (
    <section className="card card--woven step" aria-labelledby="step-h">
      <div className="step__top">
        <h2 id="step-h" ref={headingRef} tabIndex={-1}>{ok ? 'Woven. Both legs moved together.' : 'Nothing moved.'}</h2>
        <ExactSwitch />
      </div>
      <p className="lede-sm">{res.headline}</p>
      <p className="row"><ProvChip kind="actual" /><ProvChip kind="recorded" /><ProvChip kind="sandbox" /></p>

      <h3 className="ledger-h">Your limits and what happened</h3>
      <ul className="list-plain limits">
        <Limit label="Spot sold" tags={<NumTag kind="actual" />} authorised={<><Sol atoms={c.sell_atoms} /> SOL</>} actual={<><Sol atoms={sold} /> SOL</>} ok={sold === c.sell_atoms} />
        <Limit label="Perp reduced" tags={<NumTag kind="actual" />} authorised={<>{fmtLots(c.reduce_lots)} lots</>} actual={<>{fmtLots(lotsMoved * (b.perp_lots < 0n ? 1n : -1n))} lots</>} ok={lotsMoved === wantLots} />
        <Limit label="Net exposure" tags={<NumTag kind="actual" />} authorised={<>unchanged</>} actual={<><Sol atoms={res.delta.exposure_atoms} sign /> SOL</>} ok={res.delta.exposure_atoms === 0n} />
        <Limit label="Minimum USDC" tags={<>{proceedsEnforced(e) ? <NumTag kind="enforced" /> : <NumTag kind="notenforced" />}<NumTag kind="actual" /></>} authorised={<><Usdc atoms={c.min_usdc_atoms} /> USDC</>} actual={<><Usdc atoms={got} /> USDC</>} ok={got >= c.min_usdc_atoms} />
        <Limit
          label="Maximum combined cost"
          tags={<>{costOn ? <NumTag kind="enforced" /> : <NumTag kind="notenforced" />}{eco.cost_atoms !== null ? <NumTag kind="actual" /> : null}</>}
          authorised={<><Usdc atoms={c.max_cost_atoms} /> USDC</>}
          actual={eco.cost_atoms !== null ? <><Usdc atoms={eco.cost_atoms} /> USDC</> : <>not measured</>}
          ok={eco.cost_atoms !== null ? eco.cost_atoms <= c.max_cost_atoms : null}
        />
      </ul>
      <p className="muted small">The network fee is paid in SOL, so spot shows {fmtSol(a.spot_atoms, { dp: 6 })} SOL in the wallet while the position check excludes the fee.</p>

      <h3 className="ledger-h">Where you stand now</h3>
      <dl className="ledger">
        <Fig label="Spot SOL" tag="actual"><Sol atoms={a.spot_atoms} /> SOL</Fig>
        <Fig label="Phoenix SOL-PERP" tag="actual" meta={<span>{fmtLots(a.perp_lots)} lots</span>}><Sol atoms={a.perp_atoms} sign /> SOL</Fig>
        <Fig label="Net SOL exposure" tag="actual"><Sol atoms={a.exposure_atoms} sign /> SOL</Fig>
        <Fig label="Spendable USDC received" note="In your wallet" tag="actual"><Usdc atoms={got} /> USDC</Fig>
        <Fig label="Venue collateral remaining" note="Inside Phoenix, not spendable until withdrawn" tag="actual"><Usdc atoms={eco.venue_collateral_after_atoms} /> USDC</Fig>
        <Fig label="Network fee" note="Paid in SOL, outside the USDC cost limit" tag="actual"><Lamports lamports={eco.network_fee_lamports} /></Fig>
      </dl>

      <div className="receipt-card">
        <SwatchSvg swatch={sw} verdictLabel={verdictOk ? 'Completed as authorised' : res.headline} size={96} />
        <div className="receipt-card__body">
          <h3 className="ledger-h">Guard receipt</h3>
          {hash ? (
            <>
              <p className="muted small">SHA-256 of the 192-byte receipt the guard wrote inside the transaction:</p>
              <p className="hash"><code>{shortHex(hash, 14, 10)}</code>
                <button type="button" className="btn btn--quiet btn--sm" onClick={() => { void navigator.clipboard?.writeText(hash).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }); }}>
                  <Icon name="copy" /> {copied ? 'Copied' : 'Copy'}
                </button>
              </p>
            </>
          ) : (
            <p className="muted small">This run committed without a guard receipt in the record.</p>
          )}
          <p className="muted small">The swatch is woven from that hash. An even weave means the outcome matched what you authorised.</p>
          <p><Link href={`/receipt/${sc.id}/${res.lane}`}>Open the full receipt <Icon name="arrow-right" /></Link></p>
        </div>
      </div>

      <VerifyPanel evidence={e} scenario={sc} result={res} />
      <NotRemoved compact />
    </section>
  );
}

function Limit({ label, tags, authorised, actual, ok }: { label: string; tags: ReactNode; authorised: ReactNode; actual: ReactNode; ok: boolean | null }) {
  return (
    <li className="limit">
      <div className="limit__label">
        <span>{label}</span>
        <span className="limit__tags">{tags}</span>
      </div>
      <div className="limit__vals">
        <span>
          <span className="limit__k">Authorised</span>
          <span className="limit__v">{authorised}</span>
        </span>
        <Icon name="arrow-right" className="limit__arrow" />
        <span>
          <span className="limit__k">Actual</span>
          <span className="limit__v">{actual}</span>
        </span>
        {ok === null ? <span className="faint limit__mark">n/a</span> : <Mark ok={ok} />}
      </div>
    </li>
  );
}

function Mark({ ok }: { ok: boolean }) {
  return (
    <span className={`mark mark--${ok ? 'ok' : 'bad'}`}>
      <Icon name={ok ? 'check' : 'cross'} />
      <span className="sr-only">{ok ? 'within the limit' : 'outside the limit'}</span>
    </span>
  );
}
