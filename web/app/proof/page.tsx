import type { Metadata } from 'next';
import Link from 'next/link';
import { CopyButton } from '@/components/CopyButton';
import { BypassList, Draft, SwatchLegend } from '@/components/Draft';
import { DraftHost } from '@/components/DraftHost';
import { Icon } from '@/components/Icon';
import { ProvChip } from '@/components/Chips';
import { NotRemoved } from '@/components/NotRemoved';
import { getEvidence } from '@/lib/evidence-server';
import { rivalry, summaryRow, tuningDilemma } from '@/lib/compare';
import { laneName, heddleResult, resultOf } from '@/lib/evidence-view';
import { HEDDLE_LANE } from '@/lib/evidence';
import { shortHex, shortKey } from '@/lib/format';

export const metadata: Metadata = { title: 'The proof' };

export default function ProofPage() {
  const e = getEvidence();
  const rv = rivalry(e);
  const alt = rv ? e.lanes.find((l) => l.id === rv.alt) : undefined;
  const c = e.summary.cost;
  const dil = tuningDilemma(e);
  const costRows: Array<[string, string]> = [
    ['Compute units the guard adds (median)', c.guard_overhead_cu_median.toLocaleString('en-US')],
    ['Median compute units, alternative → Heddle', `${c.lane_b_median_cu.toLocaleString('en-US')} → ${c.lane_c_median_cu.toLocaleString('en-US')}`],
    ['Transaction size, alternative → Heddle', `${c.lane_b_tx_bytes} → ${c.lane_c_tx_bytes} bytes`],
    ['Guard program size', `${c.guard_binary_bytes.toLocaleString('en-US')} bytes`],
    ['Extra network fee: separate transactions (lane A) vs the guard', `${c.lane_a_extra_fee_lamports.toLocaleString('en-US')} vs ${c.lane_c_extra_fee_lamports.toLocaleString('en-US')} lamports`],
  ];

  return (
    <div className="shell">
      <header className="page-head">
        <p className="eyebrow">The proof · The Draft</p>
        <h1 className="h1-page">Every situation, executed three ways.</h1>
        <p className="lede lede--tight">
          Each row is something that can go wrong, or go right. Each column is a design. Each cell is a swatch woven from the recorded result: an even weave means the outcome matched what was authorised, a red float means exposure leaked. Open any cell to read the receipt and check it yourself.
        </p>
        <div className="chip-row"><ProvChip kind="actual" /><ProvChip kind="recorded" /></div>
      </header>

      <section aria-labelledby="sum-h" className="proof-sec">
        <h2 id="sum-h">The counts</h2>
        <div className="lanes3 lanes3--4">
          {e.summary.per_lane.map((t) => (
            <article key={t.lane} className={`card lane3${t.lane === HEDDLE_LANE ? ' lane3--heddle' : ''}`}>
              <header className="lane3__head"><span className="lane__id" aria-hidden="true">{t.lane}</span><h3>{laneName(e, t.lane)}</h3></header>
              <dl className="lane3__stats">
                <div><dt>Valid requests completed</dt><dd className="num">{t.valid_completed} of {t.valid_available}</dd></div>
                <div><dt>Valid requests wrongly refused</dt><dd className="num">{t.valid_rejected}</dd></div>
                <div><dt>Bad requests refused</dt><dd className="num">{t.correctly_rejected} of {t.invalid_scenarios}</dd></div>
                <div><dt>Bad outcomes committed</dt><dd className="num">{t.unauthorized_committed} <span className="faint">({t.exposure_leak} leaks, {t.unauthorized_change} unauthorised)</span></dd></div>
              </dl>
            </article>
          ))}
        </div>
        <p className="muted small">
          Plus {e.summary.bypass_attempts} attacks on the guard’s own transaction frame (lane C only): {e.summary.bypass_rejected} of {e.summary.bypass_attempts} refused. {summaryRow(e, HEDDLE_LANE)?.valid_rejected ? `Heddle also refused ${summaryRow(e, HEDDLE_LANE)?.valid_rejected} valid requests: that is the price of a stateless guard, shown in the Draft below.` : ''}
        </p>
        {rv && alt ? (
          <p className="callout callout--info" role="note">
            <Icon name="info" />
            <span>
              <strong>Against the strongest alternative ({alt.name.toLowerCase()}), the result is mixed on purpose.</strong>
              {` They tie on ${rv.ties} of ${rv.total} situations. Heddle is ahead on ${rv.cAhead}`}
              {rv.bAhead > 0 ? ` and behind on ${rv.bAhead}` : ''}
              {rv.bothWrong > 0 ? `; neither is correct on ${rv.bothWrong}` : ''}. A tie is a real result: where a single well-built atomic transaction is already enough, Heddle adds nothing.
            </span>
          </p>
        ) : null}
        <p className="muted small"><strong>Scope.</strong> {e.summary.scope_note}</p>
      </section>

      <section aria-labelledby="draft-h" className="proof-sec">
        <h2 id="draft-h">The Draft</h2>
        <p className="muted small">Each cell is a swatch woven from its recorded result. Open one to read the receipt. The legend is below the matrix.</p>
        <DraftHost>
          <Draft evidence={e} />
        </DraftHost>
        <SwatchLegend />
      </section>

      {dil.splitRefusesGoodTrade || dil.wideCommitsOverBudget ? (
        <section aria-labelledby="tune-h" className="proof-sec">
          <h2 id="tune-h">Why no per-leg setting is enough</h2>
          <p className="prose-lede">Lane B can limit each leg on its own. With tight limits it refuses good trades; with loose limits it accepts trades that cost more in total than you allowed. Both are in the records.</p>
          <ul className="bullets">
            {dil.splitRefusesGoodTrade ? <li><strong>Tight (split) limits refuse a good trade.</strong> <Link href={`/receipt/${dil.splitRefusesGoodTrade.id}/B`}>{dil.splitRefusesGoodTrade.title}</Link>: {resultOf(dil.splitRefusesGoodTrade, 'B')?.headline}</li> : null}
            {dil.wideCommitsOverBudget ? <li><strong>Loose (wide) limits commit over budget.</strong> <Link href={`/receipt/${dil.wideCommitsOverBudget.id}/B-wide`}>{dil.wideCommitsOverBudget.title}</Link>: {resultOf(dil.wideCommitsOverBudget, 'B-wide')?.headline}</li> : null}
            <li>Heddle checks the combined cost, so it does both correctly in these two situations.{heddleResult(dil.splitRefusesGoodTrade ?? dil.wideCommitsOverBudget!) ? '' : ''}</li>
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="byp-h" className="proof-sec">
        <h2 id="byp-h">Attacks on the guard itself</h2>
        <p className="muted">Only lane C has a guard to attack, so lanes A and B are not applicable here. {e.summary.bypass_rejected} of {e.summary.bypass_attempts} were refused.</p>
        <DraftHost>
          <BypassList evidence={e} />
        </DraftHost>
      </section>

      <section aria-labelledby="meth-h" className="proof-sec">
        <h2 id="meth-h">Method</h2>
        <div className="prose">
          <p>{e.provenance.statement}</p>
          <p>
            <strong>What is real:</strong> the program binaries below were taken read-only from Solana mainnet and executed unchanged inside LiteSVM, together with Heddle’s guard. The state they ran against is built by the harness.
          </p>
          <p>
            <strong>What is not:</strong> no transaction here touched a live cluster, no funds were used, and LiteSVM is not a validator. The Jupiter route is a snapshot ({e.provenance.jupiter.route}, slot {e.provenance.jupiter.snapshot_slot.toLocaleString('en-US')}). Heddle’s guard has not been audited.
          </p>
        </div>
        <div className="scroll-x">
          <table className="tbl progs">
            <caption className="sr-only">Programs executed to produce the records</caption>
            <thead><tr><th scope="col">Program</th><th scope="col">Address</th><th scope="col" className="num">Bytes</th><th scope="col">SHA-256</th><th scope="col">Source</th></tr></thead>
            <tbody>
              {e.provenance.programs.map((p) => (
                <tr key={p.address}>
                  <th scope="row">{p.name}</th>
                  <td><code title={p.address}>{shortKey(p.address, 5)}</code></td>
                  <td className="num">{p.bytes.toLocaleString('en-US')}</td>
                  <td><code title={p.sha256}>{shortHex(p.sha256, 10, 6)}</code></td>
                  <td>{p.source}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">Heddle guard</th>
                <td><code title={e.generated_by.guard_program_id}>{shortKey(e.generated_by.guard_program_id, 5)}</code></td>
                <td className="num">{e.generated_by.guard_bytes.toLocaleString('en-US')}</td>
                <td><code title={e.generated_by.guard_sha256}>{shortHex(e.generated_by.guard_sha256, 10, 6)}</code></td>
                <td>built from this repository at {e.generated_by.heddle_commit.slice(0, 10)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="muted small">LiteSVM {e.generated_by.litesvm} · Phoenix Rise SDK {e.generated_by.phoenix_rise}</p>
        {costRows.length > 0 ? (
          <>
            <h3 className="ledger-h">What the guard costs</h3>
            <dl className="kv">
              {costRows.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd className="num">{v}</dd></div>))}
            </dl>
          </>
        ) : null}
      </section>

      <section aria-labelledby="repro-h" className="proof-sec">
        <h2 id="repro-h">Reproduce it</h2>
        <p>Every record comes from running the programs. Run it yourself and compare the hashes.</p>
        <ol className="steps">
          <li>
            <p>Fetch the real program binaries (read-only from mainnet):</p>
            <pre className="cmd"><code>cd harness &amp;&amp; cargo run --release --bin fetch_programs</code></pre>
            <CopyButton text="cd harness && cargo run --release --bin fetch_programs" />
          </li>
          <li>
            <p>Execute every scenario against them:</p>
            <pre className="cmd"><code>{e.generated_by.command}</code></pre>
            <CopyButton text={e.generated_by.command} />
          </li>
        </ol>
        <p className="btn-row">
          <a className="btn btn--ghost" href="/evidence/evidence.json" download>
            <Icon name="download" /> Download evidence.json
          </a>
          <Link className="btn btn--quiet" href="/how">How the guard works</Link>
        </p>
      </section>

      <section className="proof-sec"><NotRemoved /></section>
    </div>
  );
}
