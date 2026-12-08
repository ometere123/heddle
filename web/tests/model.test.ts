import { describe, expect, it } from 'vitest';
import { HEDDLE_LANE } from '../lib/evidence.ts';
import { classifyStrategy, UNSUPPORTED_CATALOG } from '../lib/strategy.ts';
import { canAdvance, initialJourney, journeyReducer, type JourneyState } from '../lib/journey.ts';
import { alternativeVariants, rivalry, standing, strongestAlternative, summaryRow, tuningDilemma } from '../lib/compare.ts';
import {
  costEnforced,
  describeTxError,
  expectedAfter,
  fmtTickPrice,
  guardOnly,
  heddleResult,
  laneName,
  likeForLike,
  notionalUsdcAtoms,
  positionsOf,
  priceEnforced,
  priceMicro,
  proceedsEnforced,
  resultOf,
  scenariosByGroup,
  validScenarioFor,
  verdictInfo,
} from '../lib/evidence-view.ts';
import { loadEvidence } from './helpers.ts';

const e = loadEvidence();

describe('evidence view', () => {
  it('prices, ticks and notionals are integer math', () => {
    expect(priceMicro('59.58')).toBe(59_580_000n);
    expect(priceMicro('60')).toBe(60_000_000n);
    expect(notionalUsdcAtoms(1_000_000_000n, '59.58')).toBe(59_580_000n);
    expect(fmtTickPrice(5972)).toBe('$59.72');
    expect(fmtTickPrice(5905)).toBe('$59.05');
    expect(fmtTickPrice(100_005)).toBe('$1,000.05');
  });
  it('every enforced claim is backed by a check in the guard catalogue', () => {
    expect(proceedsEnforced(e)).toBe(true);
    expect(costEnforced(e)).toBe(true);
    expect(priceEnforced(e)).toBe(true);
  });
  it('every option has a recorded valid execution, and its limits come from the approved conditions', () => {
    for (const o of e.setup.options) {
      const sc = validScenarioFor(e, o.id)!;
      expect(sc, o.id).toBeDefined();
      expect(sc.conditions.sell_atoms).toBe(o.sell_atoms);
      expect(sc.conditions.reduce_lots).toBe(o.reduce_lots);
      expect(sc.conditions.min_usdc_atoms).toBe(o.quote_min_out_atoms);
      expect(sc.conditions.max_cost_atoms).toBe(e.setup.quote.cost_atoms + e.setup.quote.headroom_atoms);
    }
  });
  it('positions group options by the reviewed portfolio and the expected result is what was recorded', () => {
    const ps = positionsOf(e);
    expect(ps.length).toBeGreaterThanOrEqual(1);
    expect(ps.flatMap((p) => p.options).length).toBe(e.setup.options.length);
    for (const p of ps) {
      for (const run of p.options) {
        const exp = expectedAfter(p.state, run.option, e.setup.atoms_per_lot);
        const c = run.scenario.conditions;
        expect(exp.spot_atoms).toBe(c.approved_spot_after_atoms);
        expect(exp.perp_lots).toBe(c.approved_perp_after_lots);
        expect(exp.exposure_atoms).toBe(p.state.exposure_atoms);
        // `after` is the wallet after the SOL network fee, `delta` excludes it
        expect(run.result.after.spot_atoms).toBe(exp.spot_atoms - run.result.economics.network_fee_lamports);
        expect(run.result.after.perp_lots).toBe(exp.perp_lots);
      }
    }
  });
  it('quote, limits and cost relate as documented', () => {
    const q = e.setup.quote;
    const sc = validScenarioFor(e, e.setup.options[0]!.id)!;
    const c = heddleResult(sc)!;
    expect(c.economics.usdc_received_atoms).toBe(q.usdc_out_atoms);
    expect(c.economics.cost_atoms).toBe(q.cost_atoms);
    expect(c.economics.cost_atoms! <= sc.conditions.max_cost_atoms).toBe(true);
  });
  it('groups follow the documented order and the bypass attempts are guard-only', () => {
    const groups = scenariosByGroup(e).map((g) => g.group);
    expect(groups[0]).toBe('valid');
    expect(groups.at(-1)).toBe('bypass');
    expect(guardOnly(e).length).toBe(e.summary.bypass_attempts);
    expect(likeForLike(e).length + guardOnly(e).length).toBe(e.scenarios.length);
  });
  it('verdicts have a label, including not applicable', () => {
    for (const sc of e.scenarios) for (const r of sc.results) expect(verdictInfo(r.verdict).label.length).toBeGreaterThan(3);
    expect(verdictInfo('not_applicable').tone).toBe('na');
  });
  it('transaction errors are explained in plain language', () => {
    const cost = e.scenarios.find((s) => s.id === 'cost-one-atom-over-limit');
    if (cost) {
      const err = heddleResult(cost)!.txs[0]!.error!;
      const d = describeTxError(e, err);
      expect(d.check?.id).toBe('cost');
      expect(d.title).toMatch(/Heddle refused/);
    }
    const phoenix = e.scenarios.find((s) => s.id === 'perp-partial-fill');
    if (phoenix) {
      const d = describeTxError(e, resultOf(phoenix, 'B')!.txs[0]!.error!);
      expect(d.check).toBeNull();
      expect(d.title).toMatch(/Phoenix/);
    }
  });
  it('lane names resolve, including the variant', () => {
    expect(laneName(e, 'C')).toBe('Heddle');
    expect(laneName(e, 'B-wide')).toMatch(/wide/);
  });
});

describe('lane comparison', () => {
  it('the strongest alternative is B, B has a wide variant, and a tie is a real outcome', () => {
    expect(strongestAlternative(e)).toBe('B');
    expect(alternativeVariants(e)).toEqual(['B-wide']);
    const r = rivalry(e)!;
    expect(r.total).toBe(likeForLike(e).length);
    expect(r.ties + r.cAhead + r.bAhead + r.bothWrong).toBe(r.total);
    expect(r.ties).toBeGreaterThan(0);
    expect(r.cAhead).toBeGreaterThan(0);
    expect(standing(e.scenarios.find((s) => s.group === 'valid')!, 'B')).toBe('tie');
  });
  it('Heddle can lose: the false rejections are counted against it, and B ahead is possible', () => {
    const bWide = rivalry(e, 'B-wide')!;
    expect(bWide.bAhead).toBeGreaterThanOrEqual(1);
    const c = summaryRow(e, HEDDLE_LANE)!;
    expect(c.valid_rejected).toBeGreaterThanOrEqual(1);
    expect(c.unauthorized_committed).toBe(0);
    expect(summaryRow(e, 'A')!.exposure_leak).toBeGreaterThan(0);
    expect(summaryRow(e, 'B-wide')!.valid_rejected).toBe(0);
  });
  it('standing is null where a lane does not apply', () => {
    const bypass = e.scenarios.find((s) => s.group === 'bypass')!;
    expect(standing(bypass, 'B')).toBeNull();
  });
  it('the tuning dilemma has both of its halves in the records', () => {
    const d = tuningDilemma(e);
    expect(d.splitRefusesGoodTrade).not.toBeNull();
    expect(d.wideCommitsOverBudget).not.toBeNull();
  });
});

describe('strategy', () => {
  const k = 10_000_000n;
  it('supports a spot long hedged by a smaller short and reports the unmatched part', () => {
    const s = classifyStrategy({ spotAtoms: 10_000_000_000n, perpLots: -750n, atomsPerLot: k, otherPerpLots: 0n });
    expect(s.supported).toBe(true);
    if (s.supported) {
      expect(s.matchedAtoms).toBe(7_500_000_000n);
      expect(s.unmatchedSpotAtoms).toBe(2_500_000_000n);
      expect(s.netAtoms).toBe(2_500_000_000n);
    }
  });
  it('refuses with specific reasons', () => {
    const codes = (f: Parameters<typeof classifyStrategy>[0]) => {
      const s = classifyStrategy(f);
      return s.supported ? [] : s.reasons.map((r) => r.code);
    };
    const ok = { spotAtoms: 1_000_000_000n, perpLots: -100n, atomsPerLot: k, otherPerpLots: 0n };
    expect(codes({ ...ok, perpLots: 100n })).toEqual(['long_perp']);
    expect(codes({ ...ok, perpLots: 0n })).toEqual(['no_perp']);
    expect(codes({ ...ok, spotAtoms: 0n })).toEqual(['no_spot']);
    expect(codes({ ...ok, otherPerpLots: 5n })).toEqual(['other_markets']);
    expect(codes({ ...ok, restingOrders: true, isolatedChild: true, spotCollateral: true })).toEqual(['resting_orders', 'isolated_child', 'spot_collateral']);
    expect(UNSUPPORTED_CATALOG.length).toBeGreaterThanOrEqual(4);
  });
  it('a short larger than spot matches only the spot', () => {
    const s = classifyStrategy({ spotAtoms: 1_000_000_000n, perpLots: -300n, atomsPerLot: k, otherPerpLots: 0n });
    expect(s.supported && s.matchedAtoms).toBe(1_000_000_000n);
  });
  it('every recorded position is a supported strategy', () => {
    for (const p of positionsOf(e)) {
      expect(classifyStrategy({ spotAtoms: p.state.spot_atoms, perpLots: p.state.perp_lots, atomsPerLot: e.setup.atoms_per_lot, otherPerpLots: p.state.other_perp_lots }).supported).toBe(true);
    }
  });
});

describe('journey', () => {
  const run = (...a: Parameters<typeof journeyReducer>[1][]): JourneyState => a.reduce(journeyReducer, initialJourney);
  it('cannot skip a step', () => {
    expect(run({ type: 'next' }).step).toBe(1);
    expect(run({ type: 'confirm', value: true }, { type: 'next' }, { type: 'next' }).step).toBe(2);
    expect(run({ type: 'confirm', value: true }, { type: 'next' }, { type: 'choose', optionId: 'x' }, { type: 'next' }, { type: 'next' }).step).toBe(4);
    expect(run({ type: 'authorised' }).step).toBe(1);
  });
  it('reaches the receipt only through authorisation and then only resets', () => {
    const s = run({ type: 'confirm', value: true }, { type: 'next' }, { type: 'choose', optionId: 'x' }, { type: 'next' }, { type: 'next' }, { type: 'authorised' });
    expect(s.step).toBe(5);
    expect(journeyReducer(s, { type: 'back' }).step).toBe(5);
    expect(journeyReducer(s, { type: 'reset' })).toEqual(initialJourney);
    expect(canAdvance(s)).toBe(false);
  });
  it('withdrawing the confirmation clears everything downstream', () => {
    const s = run({ type: 'confirm', value: true }, { type: 'next' }, { type: 'choose', optionId: 'x' }, { type: 'next' }, { type: 'confirm', value: false });
    expect(s).toEqual(initialJourney);
  });
  it('can go back from review to quantity', () => {
    expect(run({ type: 'confirm', value: true }, { type: 'next' }, { type: 'choose', optionId: 'x' }, { type: 'next' }, { type: 'back' }).step).toBe(2);
  });
});
