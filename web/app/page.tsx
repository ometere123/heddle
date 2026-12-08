import Link from 'next/link';
import { LaneCard } from '@/components/LaneCard';
import { LoomDemo } from '@/components/LoomDemo';
import { NotRemoved } from '@/components/NotRemoved';
import { NumTag, ProvChip } from '@/components/Chips';
import { Icon } from '@/components/Icon';
import { getEvidence } from '@/lib/evidence-server';
import { costEnforced, hasCheck, likeForLike, pickStory, resultOf } from '@/lib/evidence-view';
import { rivalry, summaryRow } from '@/lib/compare';
import { HEDDLE_LANE } from '@/lib/evidence';

export default function Home() {
  const e = getEvidence();
  const story = pickStory(e);
  const rv = rivalry(e);
  const costOn = costEnforced(e);
  const total = likeForLike(e).length;
  const alt = rv ? e.lanes.find((l) => l.id === rv.alt) : undefined;
  const dev = e.dev_fixture;

  return (
    <>
      <section className="hero">
        <div className="shell hero__grid">
          <div className="hero__copy">
            <p className="eyebrow">Atomic portfolio execution on Solana</p>
            <h1>Nothing moves alone.</h1>
            <p className="lede">
              A successful transaction is not a successful outcome. Sell the spot, miss the hedge, and every transaction still says success. Heddle makes both legs move together, or not at all.
            </p>
            <div className="btn-row hero__cta">
              <Link href="/unwind" className="btn">
                Try the sandbox <Icon name="arrow-right" />
              </Link>
              <Link href="/proof" className="btn btn--ghost">
                See the proof
              </Link>
            </div>
            <p className="hero__fine">No real funds. Mainnet signing is disabled. Not audited.</p>
          </div>
          <LoomDemo />
        </div>
      </section>

      <section className="shell" aria-labelledby="snag-h">
        <p className="eyebrow">The problem</p>
        <h2 id="snag-h">A successful transaction is not a successful outcome.</h2>
        <div className="prose">
          <p>
            Closing a hedge means two moves: sell the spot, buy back the short. Done as separate transactions, each can succeed alone. If one fills and the other does not, no error is raised, and you are left holding a position you never chose. That is leg risk.
          </p>
          <p>
            Even a single transaction can hide it: an order that fills only part of its size still counts as a success. Heddle’s guard looks at the positions after the fact and reverts the whole transaction if they are not exactly what you authorised.
          </p>
        </div>
        {story ? (
          <div className="story">
            <div className="story__head">
              <h3>{story.title}</h3>
              <div className="chip-row"><ProvChip kind="actual" /><ProvChip kind="recorded" /></div>
            </div>
            <p className="muted">{story.plain}</p>
            <div className="story__lanes">
              {[e.lanes[0]?.id, HEDDLE_LANE].map((id) => {
                const r = id ? resultOf(story, id) : undefined;
                return r ? <LaneCard key={r.lane} evidence={e} scenario={story} result={r} href={`/receipt/${story.id}/${r.lane}`} /> : null;
              })}
            </div>
          </div>
        ) : null}
      </section>

      <section className="shell" aria-labelledby="cond-h">
        <p className="eyebrow">What the guard checks</p>
        <h2 id="cond-h">Three conditions, checked on-chain, in the same transaction.</h2>
        <div className="conditions">
          <article className="card cond">
            <span className="cond__n" aria-hidden="true">1</span>
            <h3>Exactly the legs you authorised</h3>
            <p>Spot falls by exactly the amount you chose. The perp short shrinks by the same amount, toward zero and never through it. Net exposure does not change. Each leg is checked on its own and together.</p>
            <NumTag kind={hasCheck(e, 'spot') && hasCheck(e, 'perp') && hasCheck(e, 'exposure') ? 'enforced' : 'notenforced'} />
          </article>
          <article className="card cond">
            <span className="cond__n" aria-hidden="true">2</span>
            <h3>At least the USDC you approved</h3>
            <p>The USDC that lands in your own account must be at least the minimum you accepted in the review. If the market moved against you, the transaction reverts.</p>
            <NumTag kind={hasCheck(e, 'proceeds') ? 'enforced' : 'notenforced'} />
          </article>
          <article className="card cond">
            <span className="cond__n" aria-hidden="true">3</span>
            <h3>No more than the cost you accepted</h3>
            <p>
              {costOn
                ? 'Spread and trading fees together, measured as the fall in your USDC-denominated equity, must stay under your limit. The network fee, paid in SOL, is separate.'
                : 'This build’s guard has no on-chain cost check yet, so the cost limit is shown for information and is not a guarantee. The network fee, paid in SOL, is separate.'}
            </p>
            <NumTag kind={costOn ? 'enforced' : 'notenforced'} />
          </article>
        </div>
        <p className="muted small">Condition 1 makes the outcome correct. Conditions 2 and 3 make it acceptable. Neither stands in for the other. <Link href="/how">How it works</Link></p>
      </section>

      <section className="shell" aria-labelledby="tested-h">
        <p className="eyebrow">How we tested it</p>
        <h2 id="tested-h">The same {total} situations, three designs, plus {e.summary.bypass_attempts} attacks on the guard itself.</h2>
        <p className="prose-lede">
          {dev
            ? 'Development fixture: these records were generated by a script for UI work. They are not the result of executing any program.'
            : 'Every situation was executed against the real Phoenix, Jupiter and Whirlpool program binaries, with Heddle’s guard, inside LiteSVM. Nothing was typed in by hand.'}
        </p>
        <div className="lanes3">
          {e.lanes.map((l) => {
            const t = summaryRow(e, l.id);
            const isC = l.id === HEDDLE_LANE;
            if (!t) return null;
            return (
              <article key={l.id} className={`card lane3${isC ? ' lane3--heddle' : ''}`}>
                <header className="lane3__head">
                  <span className="lane__id" aria-hidden="true">{l.id}</span>
                  <h3>{l.name}</h3>
                </header>
                <p className="muted">{l.blurb}</p>
                <dl className="lane3__stats">
                  <div><dt>Valid requests completed</dt><dd className="num">{t.valid_completed} of {t.valid_available}</dd></div>
                  <div><dt>Bad requests refused</dt><dd className="num">{t.correctly_rejected} of {t.invalid_scenarios}</dd></div>
                  <div><dt>Bad outcomes committed</dt><dd className="num">{t.unauthorized_committed}</dd></div>
                  <div><dt>Valid requests refused</dt><dd className="num">{t.valid_rejected}</dd></div>
                </dl>
              </article>
            );
          })}
        </div>
        {rv && alt ? (
          <p className="callout callout--info" role="note">
            <Icon name="info" />
            <span>
              <strong>An honest comparison.</strong>
              {` Against the strongest alternative (${alt.name.toLowerCase()}), Heddle ties on ${rv.ties} of ${rv.total} situations, is ahead on ${rv.cAhead}`}
              {rv.bAhead > 0 ? `, and is behind on ${rv.bAhead}` : ''}
              {rv.bothWrong > 0 ? `; neither is correct on ${rv.bothWrong}` : ''}. {e.summary.scope_note}
            </span>
          </p>
        ) : null}
        <p><Link href="/proof" className="btn btn--ghost">Open the full proof matrix <Icon name="arrow-right" /></Link></p>
      </section>

      <section className="shell">
        <NotRemoved />
      </section>

      <section className="shell closing">
        <h2>See it move together.</h2>
        <p className="lede">Reduce a sandbox hedge in five steps, then check the receipt yourself in your browser.</p>
        <div className="btn-row">
          <Link href="/unwind" className="btn">Try the sandbox <Icon name="arrow-right" /></Link>
          <Link href="/live" className="btn btn--ghost">Look at a real wallet, read-only</Link>
        </div>
      </section>
    </>
  );
}
