/**
 * Evidence schema `heddle.evidence/1`: the zod mirror of `harness/src/evidence.rs` (the producer).
 *
 * Contract notes (see the Rust file for the authority):
 *  - Atom-denominated quantities are decimal strings; here they are parsed to `bigint`.
 *    Small counters (compute units, byte sizes, error codes, slots) are plain JSON numbers.
 *  - `dev_fixture: true` bundles must never ship; `scripts/sync-evidence.mjs` enforces that.
 *  - Nothing in a real bundle is hand-written: every record comes from executing programs in LiteSVM.
 *
 * This file is imported by Node directly (type stripping) from `scripts/sync-evidence.mjs`, so it must stay
 * erasable-syntax-only TypeScript (no enums / namespaces / parameter properties) and use explicit `.ts`
 * extensions for relative imports.
 */
import { z } from 'zod';

export const EVIDENCE_SCHEMA = 'heddle.evidence/1';
/** The lane that runs the Heddle guard. It alone carries guard constraints and on-chain receipts. */
export const HEDDLE_LANE = 'C';
/** Lane ids are opaque, ordered tokens such as "A", "B1", "B2", "C": always iterate `evidence.lanes`. */
export type LaneId = string;
const laneId = z.string().regex(/^[A-Z][A-Z0-9]{0,3}$/, 'expected a lane id such as "A" or "B1"');

/** A signed decimal integer given as a string (preferred) or a safe JSON integer -> bigint. */
const big = z
  .union([z.string().regex(/^-?\d{1,60}$/, 'expected a decimal integer string'), z.number().int()])
  .transform((v) => BigInt(v));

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
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'expected a lowercase slug');
const nullable = <T extends z.ZodType>(t: T) => t.nullish().transform((v) => v ?? null);

export const PortfolioStateSchema = z.object({
  /** Native-SOL spot: wallet + wSOL ATA + quote ATA lamports (the supported accounting model). */
  spot_atoms: big,
  /** Signed Phoenix SOL-PERP position, base lots (negative = short). */
  perp_lots: big,
  /** Net lots of every other Phoenix market of the same trader (0 = none). Non-zero after an unwind = an unauthorised position elsewhere. */
  other_perp_lots: big,
  /** perp_lots * atoms_per_lot */
  perp_atoms: big,
  /** E = spot_atoms + perp_atoms (net directional exposure). */
  exposure_atoms: big,
  /** Quote (USDC) token balance in 6-decimal atoms. */
  quote_atoms: big,
});

export const UnwindOptionSchema = z.object({
  id: slug,
  label: z.string().min(1),
  sell_atoms: big,
  reduce_lots: big,
  quote_min_out_atoms: big,
});

export const SetupSchema = z.object({
  asset: z.string().min(1),
  asset_id: counter,
  atoms_per_lot: big,
  mark_price_usd: decimalPrice,
  initial: PortfolioStateSchema,
  options: z.array(UnwindOptionSchema).min(1),
});

export const LaneSchema = z.object({
  id: laneId,
  name: z.string().min(1),
  blurb: z.string().min(1),
});

export const ConstraintDefSchema = z.object({
  id: slug,
  label: z.string().min(1),
  errors: z.array(z.string()),
});

export const OutcomeSchema = z.enum(['committed', 'reverted', 'partial']);
export const VerdictSchema = z.enum([
  'correct_commit',
  'correct_rejection',
  'exposure_leak',
  'unauthorized_change',
  'wrong_rejection',
]);
export const CheckStatusSchema = z.enum(['pass', 'fail', 'not_reached']);

export const DeltaSchema = z.object({
  spot_atoms: big,
  perp_atoms: big,
  exposure_atoms: big,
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
});

export const ReceiptRecordSchema = z.object({
  /** The 136-byte `HDDLRCPT` record exactly as emitted by the guard through `sol_log_data`. */
  hex: hexBytes,
  sha256: hex64,
  decoded: ReceiptDecodedSchema,
});

export const LaneResultSchema = z.object({
  lane: laneId,
  outcome: OutcomeSchema,
  verdict: VerdictSchema,
  /** One line describing what the user is left with. */
  headline: z.string().min(1),
  before: PortfolioStateSchema,
  after: PortfolioStateSchema,
  delta: DeltaSchema,
  txs: z.array(TxRecordSchema),
  /** Lane C only: the guard's checks in evaluation order with their result. Empty for the other lanes. */
  constraints: z.array(ConstraintResultSchema),
  receipt: nullable(ReceiptRecordSchema),
});

export const ScenarioSchema = z.object({
  id: slug,
  /** "valid" | "market" | "builder" | "state" | "account" | "attack" */
  group: z.string().min(1),
  title: z.string().min(1),
  /** One plain-English sentence a first-time visitor understands. */
  plain: z.string().min(1),
  /** How the fault is injected, precisely. */
  technical: z.string().min(1),
  /** Which `setup.options[].id` this scenario unwinds. */
  option: slug,
  /** `true` when the operation is within the user's authorisation (a correct system must commit it). */
  should_commit: z.boolean(),
  /** Honest remark shown in the UI (e.g. where Heddle is stricter than strictly necessary). */
  note: nullable(z.string().min(1)),
  /** One result per lane, in the order of `Evidence.lanes` (A, B1, B2, C). */
  results: z.array(LaneResultSchema).min(2),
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
  scenarios: counter,
  should_commit: counter,
  correct_commit: counter,
  wrong_rejection: counter,
  should_reject: counter,
  correct_rejection: counter,
  exposure_leak: counter,
  unauthorized_change: counter,
});

export const CostSchema = z.object({
  lane_b_median_cu: counter,
  lane_c_median_cu: counter,
  guard_overhead_cu_median: counter,
  lane_b_tx_bytes: counter,
  lane_c_tx_bytes: counter,
  guard_binary_bytes: counter,
  /** Extra signatures / fees caused by the guard (the guard needs no extra signature). */
  extra_fee_lamports: counter,
});

export const SummarySchema = z.object({
  /** Always present in the UI next to any count: these describe a fixed, deterministic scenario set. */
  scope_note: z.string().min(1),
  per_lane: z.array(LaneSummarySchema).min(2),
  cost: CostSchema,
});

export const EvidenceSchemaZ = z.object({
  schema: z.literal(EVIDENCE_SCHEMA),
  dev_fixture: z.boolean(),
  generated_by: GeneratedBySchema,
  provenance: ProvenanceSchema,
  setup: SetupSchema,
  /** Execution lanes in display order (A, B1, B2, C). The UI must iterate this, never hard-code lane ids. */
  lanes: z.array(LaneSchema).min(2),
  /** Ordered guard checks, in the order the on-chain program evaluates them (for lane C displays). */
  constraint_catalog: z.array(ConstraintDefSchema).min(1),
  scenarios: z.array(ScenarioSchema).min(1),
  summary: SummarySchema,
});

export type Evidence = z.output<typeof EvidenceSchemaZ>;
export type EvidenceRaw = z.input<typeof EvidenceSchemaZ>;
export type PortfolioState = z.output<typeof PortfolioStateSchema>;
export type UnwindOption = z.output<typeof UnwindOptionSchema>;
export type Scenario = z.output<typeof ScenarioSchema>;
export type LaneResult = z.output<typeof LaneResultSchema>;
export type TxRecord = z.output<typeof TxRecordSchema>;
export type ReceiptRecord = z.output<typeof ReceiptRecordSchema>;
export type ReceiptDecoded = z.output<typeof ReceiptDecodedSchema>;
export type ConstraintDef = z.output<typeof ConstraintDefSchema>;
export type ConstraintResult = z.output<typeof ConstraintResultSchema>;
export type Verdict = z.output<typeof VerdictSchema>;
export type Outcome = z.output<typeof OutcomeSchema>;
export type CheckStatus = z.output<typeof CheckStatusSchema>;
export type LaneSummary = z.output<typeof LaneSummarySchema>;
export type ProgramRef = z.output<typeof ProgramRefSchema>;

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
    throw new EvidenceError('evidence.json does not match schema heddle.evidence/1', issues);
  }
  const problems = crossCheckEvidence(r.data);
  if (problems.length > 0) throw new EvidenceError('evidence.json is internally inconsistent', problems);
  return r.data;
}

/**
 * Semantic checks that the type system cannot express: identities documented in the Rust contract
 * (E = S + P, delta = after - before, perp_atoms = lots * atoms_per_lot), lane ordering, referential
 * integrity. Receipt-hex consistency lives in `receipt.ts` (it needs the byte decoder).
 */
export function crossCheckEvidence(e: Evidence): string[] {
  const out: string[] = [];
  const optionIds = new Set(e.setup.options.map((o) => o.id));
  if (optionIds.size !== e.setup.options.length) out.push('setup.options: duplicate ids');
  const laneIds = e.lanes.map((l) => l.id);
  if (new Set(laneIds).size !== laneIds.length) out.push('lanes: duplicate ids');
  if (!laneIds.includes(HEDDLE_LANE)) out.push(`lanes: the Heddle lane "${HEDDLE_LANE}" is missing`);
  if (e.summary.per_lane.map((l) => l.lane).join() !== laneIds.join()) out.push('summary.per_lane must list the same lanes in the same order as lanes');
  const seen = new Set<string>();
  const k = e.setup.atoms_per_lot;
  const checkState = (where: string, s: PortfolioState) => {
    if (s.perp_atoms !== s.perp_lots * k) out.push(`${where}: perp_atoms != perp_lots * atoms_per_lot`);
    if (s.exposure_atoms !== s.spot_atoms + s.perp_atoms) out.push(`${where}: exposure_atoms != spot_atoms + perp_atoms`);
  };
  checkState('setup.initial', e.setup.initial);
  const catalogIds = e.constraint_catalog.map((c) => c.id).join(',');
  for (const sc of e.scenarios) {
    if (seen.has(sc.id)) out.push(`scenario ${sc.id}: duplicate id`);
    seen.add(sc.id);
    if (!optionIds.has(sc.option)) out.push(`scenario ${sc.id}: unknown option "${sc.option}"`);
    if (sc.results.map((r) => r.lane).join() !== laneIds.join()) out.push(`scenario ${sc.id}: results must follow the lane order ${laneIds.join(', ')}`);
    for (const r of sc.results) {
      const w = `scenario ${sc.id} lane ${r.lane}`;
      checkState(`${w} before`, r.before);
      checkState(`${w} after`, r.after);
      if (r.delta.spot_atoms !== r.after.spot_atoms - r.before.spot_atoms) out.push(`${w}: delta.spot_atoms != after - before`);
      if (r.delta.perp_atoms !== r.after.perp_atoms - r.before.perp_atoms) out.push(`${w}: delta.perp_atoms != after - before`);
      if (r.delta.exposure_atoms !== r.after.exposure_atoms - r.before.exposure_atoms) out.push(`${w}: delta.exposure_atoms != after - before`);
      if (r.lane !== HEDDLE_LANE && r.constraints.length > 0) out.push(`${w}: only the Heddle lane carries constraints`);
      if (r.lane !== HEDDLE_LANE && r.receipt) out.push(`${w}: only the Heddle lane can carry a receipt`);
      if (r.receipt && r.outcome !== 'committed') out.push(`${w}: a receipt exists only for a committed transaction`);
      if (r.lane === HEDDLE_LANE && r.constraints.length > 0 && r.constraints.map((c) => c.id).join(',') !== catalogIds) {
        out.push(`${w}: constraints do not follow constraint_catalog order`);
      }
    }
  }
  return out;
}

/** Evidence-relative URL for a log file (validated path, served from /evidence/). */
export function logsUrl(logsFile: string): string {
  return `/evidence/${logsFile}`;
}
