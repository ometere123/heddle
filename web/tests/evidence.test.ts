import { describe, expect, it } from 'vitest';
import { HEDDLE_LANE, EvidenceError, allResults, crossCheckEvidence, isLikeForLike, parseEvidence, recomputeLaneSummary, softCheckEvidence } from '../lib/evidence.ts';
import { loadEvidence, rawEvidence } from './helpers.ts';

const e = loadEvidence();
const clone = () => structuredClone(rawEvidence()) as any; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('the real evidence bundle (heddle.evidence/2)', () => {
  it('validates, is not a dev fixture, and has the three lanes', () => {
    expect(e.schema).toBe('heddle.evidence/2');
    expect(e.dev_fixture).toBe(false);
    expect(e.lanes.map((l) => l.id)).toEqual(['A', 'B', 'C']);
    expect(e.provenance.runtime).toBe('litesvm-local');
    expect(e.scenarios.length).toBeGreaterThanOrEqual(20);
    expect(e.constraint_catalog.map((c) => c.id)).toEqual(
      expect.arrayContaining(['accounts', 'shape', 'legs', 'fresh', 'lot_size', 'direction', 'unchanged', 'eligible', 'ceiling', 'spot_delta', 'perp_delta', 'exposure', 'proceeds', 'cost']),
    );
  });
  it('passes every hard and soft consistency check', () => {
    expect(crossCheckEvidence(e)).toEqual([]);
    expect(softCheckEvidence(e)).toEqual([]);
  });
  it('the summary is exactly what the scenario records give', () => {
    for (const row of e.summary.per_lane) {
      const { lane, ...counts } = row;
      expect(recomputeLaneSummary(e, lane), lane).toEqual(counts);
    }
    expect(e.summary.per_lane.map((l) => l.lane)).toEqual(['A', 'B', 'B-wide', 'C']);
  });
  it('the guard-only scenarios are lane C only; lanes A and B have nothing to do there', () => {
    const guardOnly = e.scenarios.filter((s) => !isLikeForLike(s));
    expect(guardOnly.length).toBe(e.summary.bypass_attempts);
    for (const sc of guardOnly) {
      expect(sc.group).toBe('bypass');
      expect(sc.results.filter((r) => r.outcome === 'not_applicable').map((r) => r.lane)).toEqual(['A', 'B']);
      expect(sc.variants).toEqual([]);
    }
  });
  it('lane B carries a second tuning as a variant, labelled by its b_config', () => {
    const withVariants = e.scenarios.filter((s) => s.variants.length > 0);
    expect(withVariants.length).toBeGreaterThan(10);
    for (const sc of withVariants) expect(sc.variants.map((v) => v.lane)).toEqual(['B-wide']);
    expect(e.scenarios[0]!.b_config.kind).toBe('split');
  });
  it('should_commit equals the oracle: the verdicts are measured, not asserted', () => {
    for (const sc of e.scenarios) {
      if (sc.group === 'bypass') continue;
      expect(sc.should_commit, sc.id).toBe(sc.oracle.valid_execution_exists);
    }
  });
  it('every committed lane-C result carries a receipt and a pre-record; refusals after Pre carry the pre-record', () => {
    for (const sc of e.scenarios) {
      const c = sc.results.find((r) => r.lane === HEDDLE_LANE)!;
      if (c.outcome === 'committed') {
        expect(c.receipt, sc.id).not.toBeNull();
        expect(c.pre_record, sc.id).not.toBeNull();
      } else expect(c.receipt, sc.id).toBeNull();
    }
  });
  it('the honest limitations are in the data: Heddle refuses two valid requests and says so', () => {
    const wrong = e.scenarios.filter((s) => s.results.find((r) => r.lane === HEDDLE_LANE)!.verdict === 'wrong_rejection');
    expect(wrong.length).toBeGreaterThanOrEqual(1);
    for (const sc of wrong) expect(sc.note, sc.id).not.toBeNull();
  });
  it('network fees are reported apart from the USDC cost', () => {
    for (const sc of e.scenarios) for (const r of allResults(sc)) if (r.outcome !== 'not_applicable') expect(r.economics.network_fee_lamports, `${sc.id}/${r.lane}`).toBeGreaterThan(0n);
  });
});

describe('the contract rejects what it must', () => {
  it('a wrong schema version', () => {
    expect(() => parseEvidence({ ...clone(), schema: 'heddle.evidence/1' })).toThrow(EvidenceError);
  });
  it('unsafe log paths', () => {
    const bad = clone();
    bad.scenarios[0].results[0].txs[0].logs_file = '../etc/passwd';
    expect(() => parseEvidence(bad)).toThrow(/unsafe evidence path/);
  });
  it('broken identities', () => {
    const exposure = clone();
    exposure.scenarios[0].results[2].after.exposure_atoms = '1';
    expect(() => parseEvidence(exposure)).toThrow(/exposure_atoms != spot_atoms \+ perp_atoms/);
    const equity = clone();
    equity.scenarios[0].results[2].after.equity_atoms = '5';
    expect(() => parseEvidence(equity)).toThrow(/equity_atoms/);
    const cost = clone();
    cost.scenarios[0].results[2].economics.cost_atoms = '1';
    expect(() => parseEvidence(cost)).toThrow(/cost_atoms/);
  });
  it('lane order and lane-C-only records', () => {
    const order = clone();
    order.scenarios[0].results.reverse();
    expect(() => parseEvidence(order)).toThrow(/lane order/);
    const guarded = clone();
    guarded.scenarios[0].results[0].pre_record = guarded.scenarios[0].results[2].pre_record;
    expect(() => parseEvidence(guarded)).toThrow(/only the Heddle lane/);
  });
  it('a result cannot be not_applicable in outcome only', () => {
    const bad = clone();
    bad.scenarios[0].results[0].outcome = 'not_applicable';
    expect(() => parseEvidence(bad)).toThrow(/not_applicable/);
  });
  it('a tampered summary is a soft finding, not a crash', () => {
    const t = clone();
    t.summary.per_lane[3].unauthorized_committed = 7;
    const parsed = parseEvidence(t);
    expect(softCheckEvidence(parsed).join('\n')).toMatch(/summary\.per_lane\[C\]\.unauthorized_committed is 7/);
  });
});
