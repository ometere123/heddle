import type { Evidence, LaneResult, Scenario } from '@/lib/evidence';
import { HEDDLE_LANE } from '@/lib/evidence';
import { describeTxError, guardOnly, heddleResult, scenariosByGroup, verdictInfo } from '@/lib/evidence-view';
import { STANDING_LABEL, alternativeVariants, standing, strongestAlternative } from '@/lib/compare';
import { generateSwatch, type SwatchInput } from '@/lib/swatch';
import { swatchInputFor } from '@/lib/verify';
import { Icon, type IconName } from './Icon';
import { SwatchSvg } from './Swatch';

const GLYPH: Record<string, IconName> = { commit: 'check', reject: 'stop', leak: 'warn', change: 'alert', wrong: 'ban', na: 'dash' };

const NA_LABEL = 'Not applicable';

function Cell({ e, sc, r, tune, alt }: { e: Evidence; sc: Scenario; r: LaneResult; tune?: 'split' | 'wide'; alt?: boolean }) {
  const v = verdictInfo(r.verdict);
  const lane = e.lanes.find((l) => l.id === r.lane);
  if (r.outcome === 'not_applicable') {
    return <span className="cell cell--na" data-tune={tune} aria-label={`${sc.title}, lane ${r.lane}: ${NA_LABEL}`}><span className="cell__label">n/a</span></span>;
  }
  const input: SwatchInput = swatchInputFor(sc, r, sc.conditions.sell_atoms);
  return (
    <a
      className={`cell cell--${v.tone}`}
      href={`/receipt/${sc.id}/${r.lane}`}
      data-cell=""
      data-scenario={sc.id}
      data-lane={r.lane}
      data-verdict={r.verdict}
      data-tune={tune}
      aria-label={`${sc.title}, lane ${r.lane}${lane ? ` ${lane.name}` : alt ? ' with wide limits' : ''}: ${v.label}. Open receipt.`}
    >
      <SwatchSvg swatch={generateSwatch(input)} verdictLabel={v.label} size={48} decorative />
      <span className="cell__v">
        <Icon name={GLYPH[v.glyph] ?? 'info'} />
        <span className="cell__label">{v.short}</span>
      </span>
    </a>
  );
}

function standLabel(st: ReturnType<typeof standing>, alt: string): string | null {
  if (!st) return null;
  return st === 'tie' ? `${alt} and ${HEDDLE_LANE} tie` : st === 'c_ahead' ? `${HEDDLE_LANE} ahead of ${alt}` : st === 'b_ahead' ? `${alt} ahead of ${HEDDLE_LANE}` : STANDING_LABEL[st];
}

/**
 * The Draft: every scenario (rows) against lanes A, B and C. Lane B can be shown with its split limits (default) or its
 * wide limits (a CSS-only radio switch, so it works without script). Guard-only attacks are listed apart.
 */
export function Draft({ evidence: e }: { evidence: Evidence }) {
  const alt = strongestAlternative(e);
  const wide = alternativeVariants(e).find((v) => v.endsWith('wide')) ?? null;
  const groups = scenariosByGroup(e).filter((g) => g.group !== 'bypass');
  const cols = e.lanes.length;
  return (
    <div className="draft-root">
      {wide ? (
        <fieldset className="tune">
          <legend className="tune__legend">Lane {alt} per-leg limits</legend>
          <input type="radio" name="btune" id="btune-split" defaultChecked className="tune__in" />
          <label htmlFor="btune-split" className="tune__lab">Split: each leg may use half the allowance</label>
          <input type="radio" name="btune" id="btune-wide" className="tune__in" />
          <label htmlFor="btune-wide" className="tune__lab">Wide: each leg may use all of it</label>
        </fieldset>
      ) : null}
      <div className="draft-wrap scroll-x" role="region" aria-label="Proof matrix: scenarios by lane" tabIndex={0}>
        <table className="draft" style={{ ['--cols' as string]: cols }}>
          <caption className="sr-only">
            Each row is a situation that was executed; each column is a design. Every cell shows the outcome as a woven swatch. Select a cell to open its receipt.
          </caption>
          <thead>
            <tr>
              <th scope="col" className="draft__corner">Situation</th>
              {e.lanes.map((l) => (
                <th key={l.id} scope="col" className={`draft__lane${l.id === HEDDLE_LANE ? ' draft__lane--heddle' : ''}`}>
                  <span className="lane__id" aria-hidden="true">{l.id}</span>
                  <span className="draft__lane-name">{l.name}</span>
                  {l.id === alt && wide ? (
                    <>
                      <span className="draft__tune" data-tune="split">split limits</span>
                      <span className="draft__tune" data-tune="wide">wide limits</span>
                    </>
                  ) : null}
                </th>
              ))}
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.group}>
              <tr className="draft__group">
                <th scope="colgroup" colSpan={cols + 1}>
                  <span className="draft__group-t">{g.title}</span>
                  <span className="draft__group-b">{g.blurb}</span>
                </th>
              </tr>
              {g.scenarios.map((sc) => {
                const split = alt ? standLabel(standing(sc, alt), alt) : null;
                const wideSt = wide && alt ? standLabel(standing(sc, wide), `${alt}-wide`) : null;
                return (
                  <tr key={sc.id} className="draft__row">
                    <th scope="row" className="draft__scn">
                      <span className="draft__title">{sc.title}</span>
                      <span className="draft__plain">{sc.plain}</span>
                      {split ? <span className="draft__stand" data-tune="split">{split}</span> : null}
                      {wideSt ? <span className="draft__stand" data-tune="wide">{wideSt}</span> : null}
                      {sc.note ? <span className="draft__note">Note: {sc.note}</span> : null}
                    </th>
                    {sc.results.map((r) => {
                      const wr = wide && r.lane === alt ? sc.variants.find((v) => v.lane === wide) : undefined;
                      return (
                        <td key={r.lane} className={`draft__cell${r.lane === HEDDLE_LANE ? ' draft__cell--heddle' : ''}`}>
                          <Cell e={e} sc={sc} r={r} tune={wr ? 'split' : undefined} />
                          {wr ? <Cell e={e} sc={sc} r={wr} tune="wide" alt /> : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  );
}

/** The attacks on the guard's own transaction frame: lane C only. */
export function BypassList({ evidence: e }: { evidence: Evidence }) {
  const list = guardOnly(e);
  if (list.length === 0) return null;
  return (
    <ul className="bypass list-plain">
      {list.map((sc) => {
        const r = heddleResult(sc);
        if (!r) return null;
        const err = r.txs.map((t) => t.error).find(Boolean);
        const f = err ? describeTxError(e, err) : null;
        const v = verdictInfo(r.verdict);
        return (
          <li key={sc.id} className="bypass__row">
            <a className={`cell cell--${v.tone}`} href={`/receipt/${sc.id}/${r.lane}`} data-cell="" data-scenario={sc.id} data-lane={r.lane} data-verdict={r.verdict} aria-label={`${sc.title}: ${v.label}. Open receipt.`}>
              <SwatchSvg swatch={generateSwatch(swatchInputFor(sc, r, sc.conditions.sell_atoms))} verdictLabel={v.label} size={40} decorative />
            </a>
            <span className="bypass__text">
              <strong>{sc.title}</strong>
              <span className="muted small">{sc.plain}</span>
              {f ? <span className="small">Refused by check <code>{f.check?.id ?? 'guard'}</code> ({err?.name}). {v.label}.</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const LEGEND: Array<{ label: string; text: string; input: Partial<SwatchInput> }> = [
  { label: 'Even weave', text: 'The outcome matched what was authorised.', input: { verdict: 'correct_commit', outcome: 'committed', leakAtoms: 0n } },
  { label: 'Bare warp', text: 'Reverted: nothing was woven, nothing moved.', input: { verdict: 'correct_rejection', outcome: 'reverted', leakAtoms: 0n } },
  { label: 'Red float', text: 'Exposure leaked: a leg moved alone.', input: { verdict: 'exposure_leak', outcome: 'committed', leakAtoms: -600_000_000n } },
  { label: 'Yellow slub', text: 'An unauthorised change went through.', input: { verdict: 'unauthorized_change', outcome: 'committed', leakAtoms: 0n } },
  { label: 'Stray thread', text: 'A position appeared in another market.', input: { verdict: 'correct_commit', outcome: 'committed', leakAtoms: 0n, strayLots: 3n } },
];

export function SwatchLegend() {
  return (
    <ul className="legend list-plain" aria-label="How to read a swatch">
      {LEGEND.map((l) => {
        const sw = generateSwatch({ material: 'legend', scenarioId: 'legend', lane: 'C', verdict: 'correct_commit', outcome: 'committed', leakAtoms: 0n, scaleAtoms: 1_000_000_000n, strayLots: 0n, ...l.input });
        return (
          <li key={l.label} className="legend__item">
            <SwatchSvg swatch={sw} verdictLabel={l.label} size={40} decorative />
            <span><strong>{l.label}.</strong> {l.text}</span>
          </li>
        );
      })}
    </ul>
  );
}
