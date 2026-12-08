/**
 * Evidence schema `heddle.evidence/2`: the zod mirror of `harness/src/evidence.rs` (the producer).
 *
 * Contract notes (see the Rust file for the authority):
 *  - Atom-denominated quantities are decimal strings; here they are parsed to `bigint`.
 *    Small counters (compute units, byte sizes, error codes, ticks, slots) are plain JSON numbers.
 *  - `dev_fixture: true` bundles must never ship; `scripts/sync-evidence.mjs` enforces that.
 *  - Nothing in a real bundle is hand-written: every record comes from executing programs in LiteSVM.
 *  - Lanes are A (separate transactions), B (one atomic transaction with venue-native per-leg limits)
 *    and C (Heddle). Lane B's alternative tuning ("B-wide") lives in `Scenario.variants`.
 *  - A lane result whose `outcome` is `not_applicable` carries empty-string portfolio states
 *    (the lane has nothing to do in that scenario); they are decoded to all-zero states here.
 *  - `delta.spot_atoms` and `delta.exposure_atoms` EXCLUDE the SOL network fee, whereas `after` includes it
 *    (the fee is debited from the wallet even when a transaction reverts).
 *
 * This file is imported by Node directly (type stripping) from `scripts/sync-evidence.mjs`, so it must stay
 * erasable-syntax-only TypeScript (no enums / namespaces / parameter properties) and use explicit `.ts`
 * extensions for relative imports.
 */
import { z } from 'zod';

export const EVIDENCE_SCHEMA = 'heddle.evidence/2';
/** The lane that runs the Heddle guard. It alone carries guard constraints, pre-records and on-chain receipts. */
export const HEDDLE_LANE = 'C';
/** Lane ids are opaque tokens: "A", "B", "C" and, for variants, "B-wide". Always iterate `evidence.lanes`. */
export type LaneId = string;
const laneId = z.string().regex(/^[A-Z][A-Za-z0-9-]{0,15}$/, 'expected a lane id such as "A", "C" or "B-wide"');

/** A signed decimal integer given as a string (preferred) or a safe JSON integer -> bigint. */
const big = z
  .union([z.string().regex(/^-?\d{1,60}$/, 'expected a decimal integer string'), z.number().int()])
  .transform((v) => BigInt(v));

/** Optional quantity (field may be absent or null): bigint | null. */
const optBig = big.nullish().transform((v) => v ?? null);

/** A non-negative integer counter given as a JSON number (preferred) or decimal string -> number. */
const counter = z
  .union([z.number().int().nonnegative(), z.string().regex(/^\d{1,15}$/, 'expected a non-negative integer')])
  .transform((v) => Number(v));

const signedCounter = z.union([z.number().int(), z.string().regex(/^-?\d{1,15}$/)]).transform((v) => Number(v));

const hex64 = z.string().regex(/^[0-9a-f]{64}$/, 'expected 64 lowercase hex characters');
const hexBytes = z.string().regex(/^(?:[0-9a-f]{2})+$/, 'expected lowercase hex bytes');
const pubkey = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'expected a base58 public key');
const decimalPrice = z.string().regex(/^\d+(?:\.\d+)?$/, 'expected a decimal number string');
/** Relative evidence-log path: no traversal, no absolute paths, no odd characters. */
const evidencePath = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._\-/]*$/, 'unsafe evidence path')
  .refine((p) => !p.split('/').some((seg) => seg === '..' || seg === '.' || seg === ''), 'unsafe evidence path');
const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'expected a lowercase slug (a-z, 0-9, _ or -)');
const nullable = <T extends z.ZodType>(t: T) => t.nullish().transform((v) => v ?? null);

const PORTFOLIO_FIELDS = [
  'spot_atoms',
  'perp_lots',
  'other_perp_lots',
  'perp_atoms',
  'exposure_atoms',
  'quote_atoms',
  'venue_collateral_atoms',
  'quote_basis_atoms',
  'unsettled_funding_atoms',
  'equity_atoms',
] as const;

/** Portfolio state in base atoms (SOL: 1 SOL = 1e9 atoms; USDC: 1e6 atoms). */
export const PortfolioStateSchema = z.object({
  /** Native-SOL spot: wallet + wSOL ATA + quote ATA lamports (the supported accounting model). */
  spot_atoms: big,
  /** Signed Phoenix SOL-PERP position, base lots (negative = short). */
  perp_lots: big,
  /** Net lots of every *other* Phoenix market of the same trader (0 = none). Non-zero after an unwind = an unauthorised position elsewhere. */
  other_perp_lots: big,
  /** perp_lots * atoms_per_lot */
  perp_atoms: big,
  /** E = spot_atoms + perp_atoms (net directional exposure). */
  exposure_atoms: big,
  /** Wallet USDC balance, 6-decimal atoms (spendable). */
  quote_atoms: big,
  /** Phoenix venue collateral, USDC atoms (NOT spendable until withdrawn). */
  venue_collateral_atoms: big,
  /** Signed quote basis of the open position, USDC atoms. */
  quote_basis_atoms: big,
  unsettled_funding_atoms: big,
  /** A = wallet USDC + venue collateral + quote basis + unsettled funding (see docs/ACCOUNTING.md). */
  equity_atoms: big,
});
export type PortfolioState = z.output<typeof PortfolioStateSchema>;

/** `not_applicable` lane results carry "" for every state field. */
const EmptyStateSchema = z.object(Object.fromEntries(PORTFOLIO_FIELDS.map((f) => [f, z.literal('')]))).transform(
  (): PortfolioState => ({
    spot_atoms: 0n,
    perp_lots: 0n,
    other_perp_lots: 0n,
    perp_atoms: 0n,
    exposure_atoms: 0n,
    quote_atoms: 0n,
    venue_collateral_atoms: 0n,
    quote_basis_atoms: 0n,
    unsettled_funding_atoms: 0n,
    equity_atoms: 0n,
  }),
);
const LaneStateSchema = z.union([PortfolioStateSchema, EmptyStateSchema]);

export const UnwindOptionSchema = z.object({
  id: slug,
  label: z.string().min(1),
  sell_atoms: big,
  reduce_lots: big,
  /** Minimum USDC out of the quoted swap (quote less the user's headroom), USDC atoms. */
  quote_min_out_atoms: big,
});

/** What the review screen would have shown before the user authorised. */
export const QuoteRecordSchema = z.object({
  usdc_out_atoms: big,
  /** perp notional + taker fee - usdc received, on the pristine book (USDC atoms). */
  cost_atoms: big,
  perp_cash_flow_atoms: big,
  /** Headroom the user grants above the quoted cost for market movement (USDC atoms). */
  headroom_atoms: big,
  /** Highest Phoenix price tick the quoted order touches. */
  last_fill_tick: counter,
});

export const SetupSchema = z.object({
  asset: z.string().min(1),
  asset_id: counter,
  atoms_per_lot: big,
  mark_price_usd: decimalPrice,
  initial: PortfolioStateSchema,
  options: z.array(UnwindOptionSchema).min(1),
  quote: QuoteRecordSchema,
});

export const LaneSchema = z.object({
  id: laneId,
  name: z.string().min(1),
  blurb: z.string().min(1),
});

export const ConstraintDefSchema = z.object({
  id: slug,
  label: z.string().min(1),
  /** Guard error names that mean this constraint failed. */
  errors: z.array(z.string()),
});

export const OutcomeSchema = z.enum(['committed', 'reverted', 'partial', 'not_applicable']);
export const VerdictSchema = z.enum([
  'correct_commit',
  'correct_rejection',
  'exposure_leak',
  'unauthorized_change',
  'wrong_rejection',
  'not_applicable',
]);
export const CheckStatusSchema = z.enum(['pass', 'fail', 'not_reached']);

export const DeltaSchema = z.object({
  spot_atoms: big,
  perp_atoms: big,
  exposure_atoms: big,
});

export const EconomicsSchema = z.object({
  /** Wallet USDC actually received (spendable). */
  usdc_received_atoms: big,
  /** Remaining Phoenix collateral after the unwind (venue collateral, NOT spendable USDC). */
  venue_collateral_after_atoms: big,
  equity_before_atoms: big,
  equity_after_atoms: big,
  /** Combined unwind cost = equity before - equity after; only present when both legs executed exactly. */
  cost_atoms: optBig,
  /** SOL network fees paid, reported separately from the USDC cost. */
  network_fee_lamports: big,
});

export const TxErrorSchema = z.object({
  /** "guard" | "program" | "runtime" */
  kind: z.string().min(1),
  code: nullable(counter),
  name: z.string().min(1),
  message: z.string(),
});

export const TxRecordSchema = z.object({
  label: z.string().min(1),
  ok: z.boolean(),
  error: nullable(TxErrorSchema),
  compute_units: counter,
  tx_bytes: counter,
  fee_lamports: counter,
  /** Relative path (under the evidence directory) of the full program log of this transaction. */
  logs_file: evidencePath,
  logs_sha256: hex64,
  log_lines: counter,
});

export const ConstraintResultSchema = z.object({
  id: slug,
  status: CheckStatusSchema,
});

/** The decoded fields of the 192-byte `HDDLRCPT` v2 receipt. */
export const ReceiptDecodedSchema = z.object({
  version: counter,
  status: counter,
  asset_id: counter,
  nonce: big,
  slot: big,
  spot_before: big,
  spot_after: big,
  perp_before_lots: big,
  perp_after_lots: big,
  quote_before: big,
  quote_after: big,
  spot_sold_atoms: big,
  perp_reduced_lots: big,
  atoms_per_lot: big,
  exposure_before: big,
  exposure_after: big,
  equity_after: big,
  collateral_after: big,
  quote_basis_after: big,
  funding_after: big,
  equity_before_max: big,
  equity_after_min: big,
  quote_min_out: big,
});

export const ReceiptRecordSchema = z.object({
  /** The 192-byte `HDDLRCPT` v2 record exactly as emitted by the guard through `sol_log_data`. */
  hex: hexBytes,
  sha256: hex64,
  decoded: ReceiptDecodedSchema,
});

/** The guard's measured "before" record (`HDDLPRE1`, 96 bytes), emitted by `Pre`. */
export const PreRecordSchema = z.object({
  hex: hexBytes,
  spot: big,
  perp_lots: big,
  wallet_quote: big,
  collateral: big,
  quote_basis: big,
  funding: big,
  equity: big,
  equity_before_max: big,
});

export const LaneResultSchema = z.object({
  /** "A" | "B" | "C" | "B-wide" ... */
  lane: laneId,
  outcome: OutcomeSchema,
  verdict: VerdictSchema,
  /** One line describing what the user is left with. */
  headline: z.string().min(1),
  before: LaneStateSchema,
  after: LaneStateSchema,
  delta: DeltaSchema,
  economics: EconomicsSchema,
  txs: z.array(TxRecordSchema),
  /** Lane C only: the guard's checks in evaluation order with their result. Empty for A/B. */
  constraints: z.array(ConstraintResultSchema),
  receipt: nullable(ReceiptRecordSchema),
  pre_record: nullable(PreRecordSchema),
});

/** The conditions the user approved (what the review screen shows). USDC atoms / lots. */
export const ConditionsSchema = z.object({
  reduce_lots: big,
  sell_atoms: big,
  /** Spot after the unwind, as approved (S - q). */
  approved_spot_after_atoms: big,
  /** Perp position after the unwind, as approved (P + q), base lots. */
  approved_perp_after_lots: big,
  /** Minimum USDC that must arrive in the wallet. */
  min_usdc_atoms: big,
  /** Maximum combined unwind cost (paired execution spread + fees actually paid), USDC atoms. */
  max_cost_atoms: big,
  /** Worst Phoenix price the user authorised, in ticks. */
  perp_price_limit_ticks: counter,
});

/** An unguarded, unbounded execution of the honest legs on the market as it stands at landing. */
export const OracleSchema = z.object({
  valid_execution_exists: z.boolean(),
  reason: z.string().min(1),
  usdc_received_atoms: big,
  cost_atoms: big,
  perp_filled_lots: big,
  state_matches_review: z.boolean(),
});

/** How lane B's venue-native per-leg limits were derived. */
export const BConfigSchema = z.object({
  /** "split" (each leg may use half the headroom) | "wide" (all of it) | "none" (the builder omitted native limits). */
  kind: z.string().min(1),
  label: z.string().min(1),
  spot_min_out_atoms: big,
  perp_cap_ticks: counter,
  perp_min_fill_lots: big,
});

export const ScenarioSchema = z.object({
  id: slug,
  /** "valid" | "market" | "economics" | "state" | "funding" | "builder" | "attack" | "bypass" */
  group: z.string().min(1),
  title: z.string().min(1),
  /** One plain-English sentence a first-time visitor understands. */
  plain: z.string().min(1),
  /** How the fault is injected, precisely. */
  technical: z.string().min(1),
  /** What was injected between the quote and landing, one human-readable line each. */
  events: z.array(z.string()),
  /** Which `setup.options[].id` this scenario unwinds. */
  option: slug,
  /** `true` when a valid execution exists (a correct system must commit it). Measured, not asserted. */
  should_commit: z.boolean(),
  conditions: ConditionsSchema,
  oracle: OracleSchema,
  b_config: BConfigSchema,
  /** Honest remark shown in the UI (e.g. where Heddle is stricter than strictly necessary). */
  note: nullable(z.string().min(1)),
  /** One result per lane, in the order of `Evidence.lanes` (A, B, C). */
  results: z.array(LaneResultSchema).min(2),
  /** Extra lane-B tunings measured on the same market (e.g. "B-wide"). */
  variants: z.array(LaneResultSchema).default([]),
});

export const ProgramRefSchema = z.object({
  name: z.string().min(1),
  address: pubkey,
  sha256: hex64,
  bytes: counter,
  /** `mainnet-readonly-data` for binaries pulled read-only from mainnet; `heddle-build` for the guard. */
  source: z.string().min(1),
});

export const JupiterRouteSchema = z.object({
  id: z.string().min(1),
  in_atoms: big,
  quoted_out_atoms: big,
  min_out_atoms: big,
});

export const JupiterRefSchema = z.object({
  endpoint: z.string().min(1),
  snapshot_slot: counter,
  snapshot_unix_time: signedCounter,
  /** Human-readable route, e.g. "Whirlpool 100%". */
  route: z.string().min(1),
  routes: z.array(JupiterRouteSchema),
});

export const ProvenanceSchema = z.object({
  /** Always `litesvm-local`: the runtime that produced the records. */
  runtime: z.string().min(1),
  /** Plain-language statement shown next to the evidence in the UI. */
  statement: z.string().min(1),
  programs: z.array(ProgramRefSchema).min(1),
  jupiter: JupiterRefSchema,
});

export const GeneratedBySchema = z.object({
  /** Exact command that regenerates this file. */
  command: z.string().min(1),
  heddle_commit: z.string().min(1),
  litesvm: z.string().min(1),
  phoenix_rise: z.string().min(1),
  guard_program_id: pubkey,
  guard_sha256: hex64,
  guard_bytes: counter,
});

export const LaneSummarySchema = z.object({
  lane: laneId,
  /** Scenarios in which the lane applies (like-for-like: those where every lane applies). */
  scenarios: counter,
  valid_available: counter,
  valid_completed: counter,
  valid_rejected: counter,
  invalid_scenarios: counter,
  correctly_rejected: counter,
  /** Committed outcomes that broke something the user approved (= leaks + unauthorised changes). */
  unauthorized_committed: counter,
  exposure_leak: counter,
  unauthorized_change: counter,
});

export const CostSchema = z.object({
  lane_a_median_cu: counter,
  lane_b_median_cu: counter,
  lane_c_median_cu: counter,
  guard_overhead_cu_median: counter,
  lane_a_tx_bytes: counter,
  lane_b_tx_bytes: counter,
  lane_c_tx_bytes: counter,
  guard_binary_bytes: counter,
  /** Extra signature fee caused by lane A's second transaction / by the guard (none). */
  lane_a_extra_fee_lamports: counter,
  lane_c_extra_fee_lamports: counter,
});

export const SummarySchema = z.object({
  /** Always present in the UI next to any count: these describe a fixed, deterministic scenario set. */
  scope_note: z.string().min(1),
  per_lane: z.array(LaneSummarySchema).min(2),
  /** Attacks on the guard's own transaction frame (lane C only): attempts and rejections. */
  bypass_attempts: counter,
  bypass_rejected: counter,
  cost: CostSchema,
});

export const EvidenceSchemaZ = z.object({
  schema: z.literal(EVIDENCE_SCHEMA),
  dev_fixture: z.boolean(),
  generated_by: GeneratedBySchema,
  provenance: ProvenanceSchema,
  setup: SetupSchema,
  /** Execution lanes in display order (A, B, C). The UI iterates this, never hard-codes lane ids. */
  lanes: z.array(LaneSchema).min(2),
  /** Ordered guard checks, in the order the on-chain program evaluates them (for lane C displays). */
  constraint_catalog: z.array(ConstraintDefSchema).min(1),
  scenarios: z.array(ScenarioSchema).min(1),
  summary: SummarySchema,
});

export type Evidence = z.output<typeof EvidenceSchemaZ>;
export type EvidenceRaw = z.input<typeof EvidenceSchemaZ>;
export type UnwindOption = z.output<typeof UnwindOptionSchema>;
export type QuoteRecord = z.output<typeof QuoteRecordSchema>;
export type Scenario = z.output<typeof ScenarioSchema>;
export type Conditions = z.output<typeof ConditionsSchema>;
export type Oracle = z.output<typeof OracleSchema>;
export type BConfig = z.output<typeof BConfigSchema>;
export type LaneResult = z.output<typeof LaneResultSchema>;
export type Economics = z.output<typeof EconomicsSchema>;
export type TxRecord = z.output<typeof TxRecordSchema>;
export type TxError = z.output<typeof TxErrorSchema>;
export type ReceiptRecord = z.output<typeof ReceiptRecordSchema>;
export type ReceiptDecoded = z.output<typeof ReceiptDecodedSchema>;
export type PreRecordJson = z.output<typeof PreRecordSchema>;
export type ConstraintDef = z.output<typeof ConstraintDefSchema>;
export type ConstraintResult = z.output<typeof ConstraintResultSchema>;
export type Verdict = z.output<typeof VerdictSchema>;
export type Outcome = z.output<typeof OutcomeSchema>;
export type CheckStatus = z.output<typeof CheckStatusSchema>;
export type LaneSummary = z.output<typeof LaneSummarySchema>;
export type ProgramRef = z.output<typeof ProgramRefSchema>;
export type Lane = z.output<typeof LaneSchema>;

export class EvidenceError extends Error {
  readonly issues: string[];
  constructor(message: string, issues: string[]) {
    super(`${message}\n  - ${issues.join('\n  - ')}`);
    this.name = 'EvidenceError';
    this.issues = issues;
  }
}

/** Validate untrusted JSON against the contract. Throws `EvidenceError` listing every problem. */
export function parseEvidence(json: unknown): Evidence {
  const r = EvidenceSchemaZ.safeParse(json);
  if (!r.success) {
    const issues = r.error.issues.slice(0, 40).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new EvidenceError('evidence.json does not match schema heddle.evidence/2', issues);
  }
  const problems = crossCheckEvidence(r.data);
  if (problems.length > 0) throw new EvidenceError('evidence.json is internally inconsistent', problems);
  return r.data;
}

/** Every lane result of a scenario: the three lanes in order, then the extra B variants. */
export function allResults(sc: Scenario): LaneResult[] {
  return [...sc.results, ...sc.variants];
}

/**
 * Hard semantic checks that the type system cannot express (a failure means the bundle is broken):
 * definitional identities (perp = lots * k, E = S + P, equity = W + C + Q + F, the economics mirror the states),
 * lane ordering, referential integrity. Receipt-hex consistency lives in `receipt.ts` / the sync script.
 */
export function crossCheckEvidence(e: Evidence): string[] {
  const out: string[] = [];
  const optionIds = new Set(e.setup.options.map((o) => o.id));
  if (optionIds.size !== e.setup.options.length) out.push('setup.options: duplicate ids');
  const laneIds = e.lanes.map((l) => l.id);
  if (new Set(laneIds).size !== laneIds.length) out.push('lanes: duplicate ids');
  if (!laneIds.includes(HEDDLE_LANE)) out.push(`lanes: the Heddle lane "${HEDDLE_LANE}" is missing`);
  const catalogIds = e.constraint_catalog.map((c) => c.id);
  if (new Set(catalogIds).size !== catalogIds.length) out.push('constraint_catalog: duplicate ids');
  const k = e.setup.atoms_per_lot;
  const checkState = (where: string, s: PortfolioState) => {
    if (s.perp_atoms !== s.perp_lots * k) out.push(`${where}: perp_atoms != perp_lots * atoms_per_lot`);
    if (s.exposure_atoms !== s.spot_atoms + s.perp_atoms) out.push(`${where}: exposure_atoms != spot_atoms + perp_atoms`);
    if (s.equity_atoms !== s.quote_atoms + s.venue_collateral_atoms + s.quote_basis_atoms + s.unsettled_funding_atoms) {
      out.push(`${where}: equity_atoms != wallet USDC + venue collateral + quote basis + unsettled funding`);
    }
  };
  checkState('setup.initial', e.setup.initial);
  const variantLaneIds = new Set<string>();
  const seen = new Set<string>();
  for (const sc of e.scenarios) {
    if (seen.has(sc.id)) out.push(`scenario ${sc.id}: duplicate id`);
    seen.add(sc.id);
    if (!optionIds.has(sc.option)) out.push(`scenario ${sc.id}: unknown option "${sc.option}"`);
    if (sc.results.map((r) => r.lane).join() !== laneIds.join()) out.push(`scenario ${sc.id}: results must follow the lane order ${laneIds.join(', ')}`);
    const ids = new Set(sc.results.map((r) => r.lane));
    for (const v of sc.variants) {
      variantLaneIds.add(v.lane);
      if (ids.has(v.lane)) out.push(`scenario ${sc.id}: variant lane "${v.lane}" collides with a main lane`);
      ids.add(v.lane);
    }
    for (const r of allResults(sc)) {
      const w = `scenario ${sc.id} lane ${r.lane}`;
      const na = r.outcome === 'not_applicable';
      if (na !== (r.verdict === 'not_applicable')) out.push(`${w}: outcome and verdict must both be not_applicable or neither`);
      if (r.lane !== HEDDLE_LANE && r.constraints.length > 0) out.push(`${w}: only the Heddle lane carries constraints`);
      if (r.lane !== HEDDLE_LANE && (r.receipt || r.pre_record)) out.push(`${w}: only the Heddle lane carries guard records`);
      if (r.receipt && r.outcome !== 'committed') out.push(`${w}: a receipt exists only for a committed transaction`);
      if (r.constraints.length > 0 && r.constraints.map((c) => c.id).join(',') !== catalogIds.join(',')) {
        out.push(`${w}: constraints do not follow constraint_catalog order`);
      }
      if (na) continue;
      checkState(`${w} before`, r.before);
      checkState(`${w} after`, r.after);
      if (r.economics.equity_before_atoms !== r.before.equity_atoms) out.push(`${w}: economics.equity_before_atoms != before.equity_atoms`);
      if (r.economics.equity_after_atoms !== r.after.equity_atoms) out.push(`${w}: economics.equity_after_atoms != after.equity_atoms`);
      if (r.economics.venue_collateral_after_atoms !== r.after.venue_collateral_atoms) out.push(`${w}: economics.venue_collateral_after_atoms != after.venue_collateral_atoms`);
      if (r.economics.usdc_received_atoms !== r.after.quote_atoms - r.before.quote_atoms) out.push(`${w}: economics.usdc_received_atoms != wallet USDC after - before`);
      if (r.economics.cost_atoms !== null && r.economics.cost_atoms !== r.economics.equity_before_atoms - r.economics.equity_after_atoms) {
        out.push(`${w}: economics.cost_atoms != equity before - equity after`);
      }
      if (r.delta.perp_atoms !== r.after.perp_atoms - r.before.perp_atoms) out.push(`${w}: delta.perp_atoms != after - before`);
    }
  }
  const known = new Set([...laneIds, ...variantLaneIds]);
  for (const l of e.summary.per_lane) if (!known.has(l.lane)) out.push(`summary.per_lane: unknown lane "${l.lane}"`);
  return out;
}

/** The verdict of `lane` in a scenario (a main lane or a variant), or `not_applicable` when it has no result. */
export function verdictOfLane(sc: Scenario, lane: string): Verdict {
  return allResults(sc).find((r) => r.lane === lane)?.verdict ?? 'not_applicable';
}

/** A scenario applies to every lane (like-for-like) unless lane A has nothing to do in it (guard-frame attacks). */
export function isLikeForLike(sc: Scenario): boolean {
  return sc.results[0]?.verdict !== 'not_applicable';
}

/**
 * Recomputes one `summary.per_lane` row from the scenario records, with the producer's own definition:
 * only like-for-like scenarios count, `not_applicable` results are skipped.
 */
export function recomputeLaneSummary(e: Evidence, lane: string): Omit<LaneSummary, 'lane'> {
  const s = { scenarios: 0, valid_available: 0, valid_completed: 0, valid_rejected: 0, invalid_scenarios: 0, correctly_rejected: 0, unauthorized_committed: 0, exposure_leak: 0, unauthorized_change: 0 };
  for (const sc of e.scenarios) {
    if (!isLikeForLike(sc)) continue;
    const v = verdictOfLane(sc, lane);
    if (v === 'not_applicable') continue;
    s.scenarios++;
    if (sc.should_commit) {
      s.valid_available++;
      if (v === 'correct_commit') s.valid_completed++;
      if (v === 'wrong_rejection') s.valid_rejected++;
    } else {
      s.invalid_scenarios++;
    }
    if (v === 'correct_rejection') s.correctly_rejected++;
    if (v === 'exposure_leak') {
      s.exposure_leak++;
      s.unauthorized_committed++;
    }
    if (v === 'unauthorized_change') {
      s.unauthorized_change++;
      s.unauthorized_committed++;
    }
  }
  return s;
}

/**
 * Derived relationships that hold in the current producer but are conventions rather than definitions.
 * They never block a build (the sync script prints them as warnings; the unit tests assert there are none).
 */
export function softCheckEvidence(e: Evidence): string[] {
  const out: string[] = [];
  for (const row of e.summary.per_lane) {
    const want = recomputeLaneSummary(e, row.lane);
    for (const [k, v] of Object.entries(want)) {
      const got = row[k as keyof typeof want];
      if (got !== v) out.push(`summary.per_lane[${row.lane}].${k} is ${got}, the scenario records give ${v}`);
    }
  }
  const guardOnly = e.scenarios.filter((s) => !isLikeForLike(s));
  if (e.summary.bypass_attempts !== guardOnly.length) out.push(`summary.bypass_attempts is ${e.summary.bypass_attempts}, the scenario records give ${guardOnly.length}`);
  const rejected = guardOnly.filter((s) => verdictOfLane(s, HEDDLE_LANE) === 'correct_rejection').length;
  if (e.summary.bypass_rejected !== rejected) out.push(`summary.bypass_rejected is ${e.summary.bypass_rejected}, the scenario records give ${rejected}`);
  for (const sc of e.scenarios) {
    for (const r of allResults(sc)) {
      if (r.outcome === 'not_applicable') continue;
      const w = `scenario ${sc.id} lane ${r.lane}`;
      const fee = r.economics.network_fee_lamports;
      // `delta` excludes the SOL network fee; `after` includes it.
      if (r.delta.spot_atoms !== r.after.spot_atoms - r.before.spot_atoms + fee) out.push(`${w}: delta.spot_atoms != after - before + network fee`);
      if (r.delta.exposure_atoms !== r.after.exposure_atoms - r.before.exposure_atoms + fee) out.push(`${w}: delta.exposure_atoms != after - before + network fee`);
      const txFees = BigInt(r.txs.reduce((a, t) => a + t.fee_lamports, 0));
      if (txFees !== fee) out.push(`${w}: economics.network_fee_lamports != sum of tx fees`);
      const rc = r.receipt?.decoded;
      if (rc) {
        if (rc.spot_sold_atoms !== sc.conditions.sell_atoms) out.push(`${w}: receipt.spot_sold_atoms != conditions.sell_atoms`);
        if (rc.perp_reduced_lots !== sc.conditions.reduce_lots) out.push(`${w}: receipt.perp_reduced_lots != conditions.reduce_lots`);
        if (rc.quote_min_out !== sc.conditions.min_usdc_atoms) out.push(`${w}: receipt.quote_min_out != conditions.min_usdc_atoms`);
        if (rc.equity_before_max - rc.equity_after_min !== sc.conditions.max_cost_atoms) out.push(`${w}: receipt equity bounds != conditions.max_cost_atoms`);
        if (rc.equity_after !== r.after.equity_atoms) out.push(`${w}: receipt.equity_after != after.equity_atoms`);
        if (rc.collateral_after !== r.after.venue_collateral_atoms) out.push(`${w}: receipt.collateral_after != after.venue_collateral_atoms`);
      }
      const pre = r.pre_record;
      if (pre) {
        if (pre.equity !== r.before.equity_atoms) out.push(`${w}: pre_record.equity != before.equity_atoms`);
        if (pre.collateral !== r.before.venue_collateral_atoms) out.push(`${w}: pre_record.collateral != before.venue_collateral_atoms`);
        if (pre.wallet_quote !== r.before.quote_atoms) out.push(`${w}: pre_record.wallet_quote != before.quote_atoms`);
      }
    }
  }
  return out;
}

/** Evidence-relative URL for a log file (validated path, served from /evidence/). */
export function logsUrl(logsFile: string): string {
  return `/evidence/${logsFile}`;
}
