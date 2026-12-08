/**
 * Pure helpers over a validated `Evidence` bundle. No React, no I/O: shared by pages, the journey,
 * the proof matrix and the tests. Every quantity stays an integer (bigint) until the final format call.
 */
import {
  HEDDLE_LANE,
  allResults,
  isLikeForLike,
  type ConstraintDef,
  type Evidence,
  type LaneResult,
  type PortfolioState,
  type Scenario,
  type TxError,
  type UnwindOption,
  type Verdict,
} from './evidence.ts';

/** "59.58" -> 59_580_000n (6 decimals, extra digits truncated). */
export function priceMicro(price: string): bigint {
  const [w = '0', f = ''] = price.split('.');
  return BigInt(w) * 1_000_000n + BigInt((f + '000000').slice(0, 6));
}

/** USDC atoms of `sellAtoms` SOL at `mark` ("59.58"); an ESTIMATE used only to express costs in bps. */
export function notionalUsdcAtoms(sellAtoms: bigint, mark: string): bigint {
  return (sellAtoms * priceMicro(mark)) / 1_000_000_000n;
}

/** A Phoenix price tick is USD 0.01 per SOL: 5972 ticks -> "$59.72". */
export function fmtTickPrice(ticks: number): string {
  const whole = Math.floor(ticks / 100);
  return `$${whole.toLocaleString('en-US')}.${String(ticks % 100).padStart(2, '0')}`;
}

export const hasConstraint = (e: Evidence, id: string): boolean => e.constraint_catalog.some((c) => c.id === id);
/** True when some check in the guard's catalogue fails with this exact guard error name. */
export const catalogHasError = (e: Evidence, errorName: string): boolean => e.constraint_catalog.some((c) => c.errors.includes(errorName));
/** Guard checks by meaning. A condition may be called ENFORCED ON-CHAIN only if the catalogue lists its check. */
export const CHECK_IDS = {
  spot: ['spot_delta'],
  perp: ['perp_delta'],
  exposure: ['exposure'],
  proceeds: ['proceeds'],
  cost: ['cost'],
  price: ['legs'],
} as const;
export type CheckKind = keyof typeof CHECK_IDS;
export const hasCheck = (e: Evidence, kind: CheckKind): boolean => CHECK_IDS[kind].some((id) => hasConstraint(e, id));
/** The worst-price bound is enforced on-chain only if the catalogue's `legs` check can fail with `PriceBoundViolated`. */
export const priceEnforced = (e: Evidence): boolean => catalogHasError(e, 'PriceBoundViolated');
export const proceedsEnforced = (e: Evidence): boolean => hasCheck(e, 'proceeds');
export const costEnforced = (e: Evidence): boolean => hasCheck(e, 'cost') && catalogHasError(e, 'CostBoundViolated');

export const optionOf = (e: Evidence, id: string): UnwindOption | undefined => e.setup.options.find((o) => o.id === id);
/** A lane's result in a scenario: a main lane, or a variant such as "B-wide". */
export const resultOf = (sc: Scenario, lane: string): LaneResult | undefined => allResults(sc).find((r) => r.lane === lane);
export const heddleResult = (sc: Scenario): LaneResult | undefined => resultOf(sc, HEDDLE_LANE);
export const scenarioOf = (e: Evidence, id: string): Scenario | undefined => e.scenarios.find((s) => s.id === id);
/** The recorded scenario in which this option is executed exactly as authorised (a correct system commits it). */
export const validScenarioFor = (e: Evidence, optionId: string): Scenario | undefined =>
  e.scenarios.find((s) => s.group === 'valid' && s.option === optionId && s.should_commit && heddleResult(s)?.verdict === 'correct_commit');
export const laneMeta = (e: Evidence, id: string) => e.lanes.find((l) => l.id === id);
export const checkOf = (e: Evidence, id: string): ConstraintDef | undefined => e.constraint_catalog.find((c) => c.id === id);
/** The guard check a guard error belongs to (the check that failed), by the catalogue's own error lists. */
export const checkForError = (e: Evidence, errorName: string): ConstraintDef | undefined => e.constraint_catalog.find((c) => c.errors.includes(errorName));

/** One recorded option together with the scenario/result that executed it exactly as authorised. */
export interface OptionRun {
  option: UnwindOption;
  scenario: Scenario;
  /** Lane C's recorded result (the guarded execution). */
  result: LaneResult;
}

/** A recorded portfolio the journey can unwind, with the options that were executed against it. */
export interface Position {
  key: string;
  /** The portfolio state at review time (lane C `before`). */
  state: PortfolioState;
  options: OptionRun[];
}

/**
 * The distinct reviewed portfolios of the valid scenarios (keyed by spot and perp lots), each with its options.
 * The journey only offers what was actually executed and recorded; `setup.initial` is the first position's state.
 */
export function positionsOf(e: Evidence): Position[] {
  const out: Position[] = [];
  for (const option of e.setup.options) {
    const scenario = validScenarioFor(e, option.id);
    const result = scenario ? heddleResult(scenario) : undefined;
    if (!scenario || !result) continue;
    const key = `${result.before.spot_atoms}:${result.before.perp_lots}:${result.before.other_perp_lots}`;
    const existing = out.find((p) => p.key === key);
    if (existing) existing.options.push({ option, scenario, result });
    else out.push({ key, state: result.before, options: [{ option, scenario, result }] });
  }
  return out;
}

/** Positions after exactly executing `o` against `s` (what the guard enforces; excludes the SOL network fee). */
export function expectedAfter(s: PortfolioState, o: UnwindOption, k: bigint) {
  const spot = s.spot_atoms - o.sell_atoms;
  const perpLots = s.perp_lots + (s.perp_lots < 0n ? o.reduce_lots : -o.reduce_lots);
  const perp = perpLots * k;
  return { spot_atoms: spot, perp_lots: perpLots, perp_atoms: perp, exposure_atoms: spot + perp };
}

/** The SOL fee paid for `r`, in lamports (a failed transaction still pays it). */
export const feeOf = (r: LaneResult): bigint => r.economics.network_fee_lamports;

export const GROUP_ORDER = ['valid', 'market', 'economics', 'builder', 'state', 'funding', 'attack', 'bypass'] as const;
const GROUP_TITLES: Record<string, { title: string; blurb: string }> = {
  valid: { title: 'Valid requests', blurb: 'Everything is within what the user approved. A correct system must complete these.' },
  market: { title: 'The market misbehaves', blurb: 'Fills are partial or missing, the price runs away from the limit.' },
  economics: { title: 'Costs and limits', blurb: 'Each leg can look fine while the total does not, or the other way round.' },
  builder: { title: 'The app builds the wrong transaction', blurb: 'A bug or hostile front end asks for the wrong size, or forgets a limit.' },
  state: { title: 'The world changed after you reviewed', blurb: 'Positions, balances or funding differ from what you approved.' },
  funding: { title: 'Funding and entry price', blurb: 'The accounting must treat funding and unrealised profit honestly.' },
  attack: { title: 'Hostile transactions', blurb: 'Extra instructions that try to move your money.' },
  bypass: { title: 'Attacks on the guard itself', blurb: 'Lane C only: attempts to skip, duplicate or reorder the guard’s own instructions.' },
};
export function groupTitle(g: string): { title: string; blurb: string } {
  return GROUP_TITLES[g] ?? { title: g, blurb: '' };
}

export interface ScenarioGroup {
  group: string;
  title: string;
  blurb: string;
  scenarios: Scenario[];
}
export function scenariosByGroup(e: Evidence): ScenarioGroup[] {
  const order = [...GROUP_ORDER] as string[];
  for (const s of e.scenarios) if (!order.includes(s.group)) order.push(s.group);
  return order
    .map((g) => ({ group: g, ...groupTitle(g), scenarios: e.scenarios.filter((s) => s.group === g) }))
    .filter((g) => g.scenarios.length > 0);
}

/** Scenarios where every lane applies (the like-for-like set) versus the guard-only ones. */
export const likeForLike = (e: Evidence): Scenario[] => e.scenarios.filter(isLikeForLike);
export const guardOnly = (e: Evidence): Scenario[] => e.scenarios.filter((s) => !isLikeForLike(s));

export type Tone = 'good' | 'bad' | 'warn' | 'na';
export type Glyph = 'commit' | 'reject' | 'leak' | 'change' | 'wrong' | 'na';
export interface VerdictInfo {
  label: string;
  short: string;
  tone: Tone;
  glyph: Glyph;
}
const VERDICTS: Record<Verdict, VerdictInfo> = {
  correct_commit: { label: 'Completed as authorised', short: 'Completed', tone: 'good', glyph: 'commit' },
  correct_rejection: { label: 'Refused. Nothing moved', short: 'Refused', tone: 'good', glyph: 'reject' },
  exposure_leak: { label: 'Exposure leaked', short: 'Leaked', tone: 'bad', glyph: 'leak' },
  unauthorized_change: { label: 'Unauthorised change went through', short: 'Unauthorised', tone: 'bad', glyph: 'change' },
  wrong_rejection: { label: 'Refused a valid request', short: 'Wrongly refused', tone: 'warn', glyph: 'wrong' },
  not_applicable: { label: 'Not applicable to this lane', short: 'n/a', tone: 'na', glyph: 'na' },
};
export const verdictInfo = (v: Verdict): VerdictInfo => VERDICTS[v];

/** Outcome words for a lane result row (what happened to the transactions). */
export function outcomeWord(r: LaneResult): string {
  switch (r.outcome) {
    case 'committed':
      return 'Committed';
    case 'reverted':
      return 'Reverted';
    case 'partial':
      return 'Partly committed';
    default:
      return 'Not applicable';
  }
}

/** Compact scenario slug for display/aria: "valid-reduce-1" -> "valid reduce 1". */
export const humanId = (id: string): string => id.replace(/[-_]/g, ' ');

/** The lane's human name ("Careful atomic transaction") with a fallback for variant ids such as "B-wide". */
export function laneName(e: Evidence, lane: string): string {
  const m = laneMeta(e, lane);
  if (m) return m.name;
  const base = laneMeta(e, lane.split('-')[0] ?? lane);
  return base ? `${base.name} (${lane.split('-').slice(1).join(' ')} limits)` : lane;
}

export interface TxFailure {
  /** The guard check that refused, if the error is the guard's. */
  check: ConstraintDef | null;
  /** Short title of what stopped the transaction. */
  title: string;
  /** Plain-language detail. */
  detail: string;
}

/** Plain-language account of why a transaction failed, from the recorded error and the guard catalogue. */
export function describeTxError(e: Evidence, err: TxError): TxFailure {
  if (err.kind === 'guard') {
    const check = checkForError(e, err.name) ?? null;
    return {
      check,
      title: `Heddle refused: ${err.name}`,
      detail: check ? `Check “${check.id}” failed. ${check.label}.` : 'The guard rejected the transaction.',
    };
  }
  const phoenix = /Phoenix/i.test(err.name);
  const detail = err.message.replace(/^custom program error: 0x[0-9a-f]+\s*/i, '').replace(/^Program log:\s*/i, '');
  return { check: null, title: phoenix ? err.name : `${err.name}`, detail: detail || err.message };
}

/**
 * The scenario that best tells the leg-risk story: lane A completes with exposure leaked while Heddle (lane C) is
 * correct. Prefers the market faults, and among them a partial fill.
 */
export function pickStory(e: Evidence): Scenario | undefined {
  const firstLane = e.lanes[0]?.id;
  if (!firstLane) return undefined;
  const leaks = e.scenarios.filter((sc) => {
    const a = resultOf(sc, firstLane);
    const c = heddleResult(sc);
    return a?.verdict === 'exposure_leak' && c && (c.verdict === 'correct_rejection' || c.verdict === 'correct_commit');
  });
  const partialFill = leaks.find((sc) => sc.group === 'market' && /partial/.test(sc.id));
  return partialFill ?? leaks.find((sc) => sc.group === 'market') ?? leaks[0];
}
