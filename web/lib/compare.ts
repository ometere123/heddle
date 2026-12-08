/**
 * Lane comparison (A separate transactions, B careful atomic transaction, C Heddle; B-wide is B's second tuning).
 * Everything here is derived from the recorded verdicts: nothing is asserted that the records do not show.
 * A tie with B is a first-class result, and so is a lane-C false rejection.
 */
import { HEDDLE_LANE, isLikeForLike, verdictOfLane, type Evidence, type LaneId, type LaneSummary, type Scenario, type Verdict } from './evidence.ts';

export const isCorrect = (v: Verdict): boolean => v === 'correct_commit' || v === 'correct_rejection';

/** The strongest non-Heddle main lane: the last lane before Heddle's (lane "B"). */
export function strongestAlternative(e: Evidence): LaneId | null {
  const others = e.lanes.filter((l) => l.id !== HEDDLE_LANE);
  return others[others.length - 1]?.id ?? null;
}

/** The extra tunings of the strongest alternative that exist in the bundle (e.g. ["B-wide"]), in first-seen order. */
export function alternativeVariants(e: Evidence): LaneId[] {
  const alt = strongestAlternative(e);
  const out: LaneId[] = [];
  for (const sc of e.scenarios) for (const v of sc.variants) if (alt && v.lane.startsWith(`${alt}-`) && !out.includes(v.lane)) out.push(v.lane);
  return out;
}

export type Standing = 'tie' | 'c_ahead' | 'b_ahead' | 'both_wrong';

/** How Heddle compares with `altLane` in one scenario; null when either lane has no applicable result. */
export function standing(sc: Scenario, altLane: LaneId): Standing | null {
  const bv = verdictOfLane(sc, altLane);
  const cv = verdictOfLane(sc, HEDDLE_LANE);
  if (bv === 'not_applicable' || cv === 'not_applicable') return null;
  const bOk = isCorrect(bv);
  const cOk = isCorrect(cv);
  if (bOk && cOk) return 'tie';
  if (cOk) return 'c_ahead';
  if (bOk) return 'b_ahead';
  return 'both_wrong';
}

export const STANDING_LABEL: Record<Standing, string> = {
  tie: 'Tie: both correct',
  c_ahead: 'Heddle ahead',
  b_ahead: 'Alternative ahead',
  both_wrong: 'Neither correct',
};

export interface Rivalry {
  alt: LaneId;
  /** Scenarios where both lanes apply (like-for-like). */
  total: number;
  ties: number;
  cAhead: number;
  bAhead: number;
  bothWrong: number;
}

/** Tallies Heddle against `alt` (default: the strongest alternative) over the like-for-like scenarios. */
export function rivalry(e: Evidence, alt: LaneId | null = strongestAlternative(e)): Rivalry | null {
  if (!alt) return null;
  const r: Rivalry = { alt, total: 0, ties: 0, cAhead: 0, bAhead: 0, bothWrong: 0 };
  for (const sc of e.scenarios) {
    if (!isLikeForLike(sc)) continue;
    const s = standing(sc, alt);
    if (!s) continue;
    r.total++;
    if (s === 'tie') r.ties++;
    else if (s === 'c_ahead') r.cAhead++;
    else if (s === 'b_ahead') r.bAhead++;
    else r.bothWrong++;
  }
  return r;
}

/** The producer's summary row for a lane (counts are over the like-for-like scenarios only). */
export const summaryRow = (e: Evidence, lane: LaneId): LaneSummary | undefined => e.summary.per_lane.find((l) => l.lane === lane);

export interface TuningDilemma {
  /** A valid request that B's split limits wrongly refuse while the wide limits complete it. */
  splitRefusesGoodTrade: Scenario | null;
  /** A request over the user's total cost limit that B's wide limits commit while the split limits refuse it. */
  wideCommitsOverBudget: Scenario | null;
}

/** Finds, in the records, the two scenarios that show why no single tuning of per-leg limits is enough. */
export function tuningDilemma(e: Evidence): TuningDilemma {
  const alt = strongestAlternative(e);
  const wide = alternativeVariants(e).find((v) => v.endsWith('wide'));
  if (!alt || !wide) return { splitRefusesGoodTrade: null, wideCommitsOverBudget: null };
  const splitRefusesGoodTrade =
    e.scenarios.find((sc) => sc.should_commit && verdictOfLane(sc, alt) === 'wrong_rejection' && verdictOfLane(sc, wide) === 'correct_commit') ?? null;
  const wideCommitsOverBudget =
    e.scenarios.find((sc) => !sc.should_commit && verdictOfLane(sc, alt) === 'correct_rejection' && verdictOfLane(sc, wide) === 'unauthorized_change') ?? null;
  return { splitRefusesGoodTrade, wideCommitsOverBudget };
}
