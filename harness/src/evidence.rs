//! Evidence schema `heddle.evidence/2` — the contract between the Rust harness (producer) and the
//! web app (consumer, see `web/lib/evidence.ts`, which mirrors this file with zod).
//!
//! Conventions
//! * Every 64-bit-or-wider integer quantity is serialised as a **decimal string** (JS-safe; parse with `BigInt`).
//!   Small counters (compute units, byte sizes, error codes, tick numbers) are plain JSON numbers.
//! * `dev_fixture` is `false` for real harness output. A bundle with `dev_fixture: true` must never ship.
//! * Nothing in a bundle is hand-written: every record is produced by executing programs in LiteSVM
//!   (provenance `litesvm-local`). Counts in `summary` describe the fixed scenario set only; they are
//!   **not** market statistics and must never be presented as such.
//! * Three lanes, always the same: **A** separate transactions; **B** one atomic transaction with
//!   venue-native per-leg limits (strong baseline); **C** Heddle (B's legs + the guard). Where the
//!   tuning of B's per-leg limits matters, extra labelled B variants are listed in `Scenario.variants`.
//! * Lanes are *measured*: the verdict of a lane is computed from the portfolio state before and after
//!   (see `docs/PROOF.md`), never asserted by hand.
//!
//! v2 (this file) replaced v1's four lanes (A, B1, B2, C) by A/B/C and added the economics: the
//! user's approved conditions, the unguarded "oracle" execution, per-lane USDC economics and the
//! guard's equity receipt.
use serde::{Deserialize, Serialize};

pub const SCHEMA: &str = "heddle.evidence/2";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Bundle {
    pub schema: String,
    pub dev_fixture: bool,
    pub generated_by: GeneratedBy,
    pub provenance: Provenance,
    pub setup: Setup,
    pub lanes: Vec<Lane>,
    /// Ordered guard checks, in the order the on-chain program evaluates them (for lane C displays).
    pub constraint_catalog: Vec<ConstraintDef>,
    pub scenarios: Vec<Scenario>,
    pub summary: Summary,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GeneratedBy {
    /// Exact command that regenerates this file.
    pub command: String,
    pub heddle_commit: String,
    pub litesvm: String,
    pub phoenix_rise: String,
    pub guard_program_id: String,
    pub guard_sha256: String,
    pub guard_bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Provenance {
    /// Always `litesvm-local`: the runtime that produced the records.
    pub runtime: String,
    /// Plain-language statement shown next to the evidence in the UI.
    pub statement: String,
    pub programs: Vec<ProgramRef>,
    pub jupiter: JupiterRef,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ProgramRef {
    pub name: String,
    pub address: String,
    pub sha256: String,
    pub bytes: u64,
    /// `mainnet-readonly-data` for binaries pulled read-only from mainnet; `heddle-build` for the guard.
    pub source: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct JupiterRef {
    pub endpoint: String,
    pub snapshot_slot: u64,
    pub snapshot_unix_time: i64,
    /// Human-readable route, e.g. "Whirlpool 100%".
    pub route: String,
    pub routes: Vec<JupiterRoute>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct JupiterRoute {
    pub id: String,
    pub in_atoms: String,
    pub quoted_out_atoms: String,
    pub min_out_atoms: String,
}

/// Portfolio state in base atoms (SOL: 1 SOL = 1_000_000_000 atoms). All quantities are decimal strings.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct PortfolioState {
    /// Native-SOL spot: wallet + wSOL ATA + quote ATA lamports (the supported accounting model).
    pub spot_atoms: String,
    /// Signed Phoenix SOL-PERP position, base lots (negative = short).
    pub perp_lots: String,
    /// Net lots of every *other* Phoenix market of the same trader (0 = none).
    pub other_perp_lots: String,
    /// `perp_lots * atoms_per_lot`.
    pub perp_atoms: String,
    /// E = spot_atoms + perp_atoms (net directional exposure).
    pub exposure_atoms: String,
    /// Wallet USDC balance in 6-decimal atoms (spendable).
    pub quote_atoms: String,
    /// Phoenix venue collateral in USDC atoms (not spendable until withdrawn).
    pub venue_collateral_atoms: String,
    /// Signed quote basis of the open position and unsettled funding, USDC atoms.
    pub quote_basis_atoms: String,
    pub unsettled_funding_atoms: String,
    /// `A = wallet USDC + venue collateral + quote basis + unsettled funding` (see docs/ACCOUNTING.md).
    pub equity_atoms: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Setup {
    pub asset: String,
    pub asset_id: u32,
    pub atoms_per_lot: String,
    pub mark_price_usd: String,
    pub initial: PortfolioState,
    /// The unwind sizes that were actually executed (the UI may only offer these).
    pub options: Vec<UnwindOption>,
    /// The quote every scenario starts from (an unguarded execution on the pristine market).
    pub quote: QuoteRecord,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct UnwindOption {
    pub id: String,
    pub label: String,
    pub sell_atoms: String,
    pub reduce_lots: String,
    pub quote_min_out_atoms: String,
}

/// What the review screen would have shown before the user authorised: quoted proceeds, the quoted
/// combined cost, and the headroom the user granted on top of it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct QuoteRecord {
    pub usdc_out_atoms: String,
    /// `perp notional + taker fee - usdc received` on the pristine book (USDC atoms).
    pub cost_atoms: String,
    pub perp_cash_flow_atoms: String,
    /// The headroom the user grants above the quote for market movement (USDC atoms).
    pub headroom_atoms: String,
    /// Highest Phoenix price tick the quoted order touches.
    pub last_fill_tick: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Lane {
    /// "A" separate transactions | "B" one atomic tx with venue-native per-leg limits |
    /// "C" Heddle: B's legs plus the guard (portfolio-level conditions enforced on-chain).
    pub id: String,
    pub name: String,
    pub blurb: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ConstraintDef {
    pub id: String,
    pub label: String,
    /// Guard error names that mean this constraint failed.
    pub errors: Vec<String>,
}

/// The five conditions the user approved (what the review screen shows), in USDC atoms / lots.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Conditions {
    pub reduce_lots: String,
    pub sell_atoms: String,
    /// Spot after the unwind, as approved (`S - q`).
    pub approved_spot_after_atoms: String,
    /// Perp position after the unwind, as approved (`P + q`), base lots.
    pub approved_perp_after_lots: String,
    /// Minimum USDC that must arrive in the wallet.
    pub min_usdc_atoms: String,
    /// Maximum combined unwind cost (paired execution spread + fees actually paid), USDC atoms.
    pub max_cost_atoms: String,
    /// Worst Phoenix price the user authorised, in ticks.
    pub perp_price_limit_ticks: u64,
}

/// An unguarded, unbounded execution of the *honest* legs on the market as it stands at landing.
/// It answers: "did a valid execution exist?" — so a rejection can be called right or wrong.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct OracleRecord {
    pub valid_execution_exists: bool,
    /// Plain-language reason (generated from the measured numbers).
    pub reason: String,
    pub usdc_received_atoms: String,
    pub cost_atoms: String,
    pub perp_filled_lots: String,
    pub state_matches_review: bool,
}

/// How lane B's venue-native per-leg limits were derived.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct BConfig {
    /// "split" (each leg may use half the headroom) | "wide" (each leg may use all of it) |
    /// "none" (the builder omitted native limits).
    pub kind: String,
    pub label: String,
    pub spot_min_out_atoms: String,
    pub perp_cap_ticks: u64,
    pub perp_min_fill_lots: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Scenario {
    pub id: String,
    /// "valid" | "market" | "economics" | "state" | "funding" | "builder" | "attack" | "bypass"
    pub group: String,
    pub title: String,
    /// One plain-English sentence a first-time visitor understands.
    pub plain: String,
    /// How the fault is injected, precisely.
    pub technical: String,
    /// What was injected between review and landing, one human-readable line each.
    pub events: Vec<String>,
    /// Which `setup.options[].id` this scenario unwinds.
    pub option: String,
    /// `true` when a valid execution exists (a correct system must commit it). Measured, not asserted.
    pub should_commit: bool,
    pub conditions: Conditions,
    pub oracle: OracleRecord,
    pub b_config: BConfig,
    /// Honest remark shown in the UI (e.g. where Heddle is stricter than strictly necessary).
    pub note: Option<String>,
    /// Lanes in order A, B, C (same order as `Bundle.lanes`).
    pub results: Vec<LaneResult>,
    /// Extra lane-B tunings measured on the same market (shown only where tuning matters).
    pub variants: Vec<LaneResult>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    /// Every transaction in the lane landed.
    Committed,
    /// Nothing landed.
    Reverted,
    /// Lane A only: some transactions landed and others failed.
    Partial,
    /// The lane has no meaning for this scenario (e.g. attacks that only target the guard).
    NotApplicable,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// Authorised operation committed with exactly the authorised changes, proceeds and cost.
    CorrectCommit,
    /// No valid execution existed and nothing changed.
    CorrectRejection,
    /// Net exposure changed: the user is left with unintended directional risk.
    ExposureLeak,
    /// Net exposure may be intact, but a position, proceeds or cost condition the user approved is broken.
    UnauthorizedChange,
    /// A valid execution existed and the lane rejected it.
    WrongRejection,
    NotApplicable,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LaneResult {
    /// "A" | "B" | "C" | "B-wide" | "B-tight" ...
    pub lane: String,
    pub outcome: Outcome,
    pub verdict: Verdict,
    /// One line describing what the user is left with.
    pub headline: String,
    pub before: PortfolioState,
    pub after: PortfolioState,
    pub delta: Delta,
    pub economics: Economics,
    pub txs: Vec<TxRecord>,
    /// Lane C only: the guard's checks in evaluation order with their result. Empty for A/B.
    pub constraints: Vec<ConstraintResult>,
    pub receipt: Option<ReceiptRecord>,
    pub pre_record: Option<PreRecordDecoded>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Delta {
    pub spot_atoms: String,
    pub perp_atoms: String,
    pub exposure_atoms: String,
}

/// USDC economics measured around the lane's transactions (all atoms, signed decimal strings).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Economics {
    /// Wallet USDC actually received (spendable).
    pub usdc_received_atoms: String,
    /// Remaining Phoenix collateral after the unwind (venue collateral, NOT spendable USDC).
    pub venue_collateral_after_atoms: String,
    pub equity_before_atoms: String,
    pub equity_after_atoms: String,
    /// Combined unwind cost = equity before - equity after. Only present when both legs executed
    /// exactly (otherwise the number is not a cost of the authorised operation).
    pub cost_atoms: Option<String>,
    /// SOL network fees paid, reported separately from the USDC cost.
    pub network_fee_lamports: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TxRecord {
    pub label: String,
    pub ok: bool,
    pub error: Option<TxError>,
    pub compute_units: u64,
    pub tx_bytes: u64,
    pub fee_lamports: u64,
    /// Relative path (under the evidence directory) of the full program log of this transaction.
    pub logs_file: String,
    pub logs_sha256: String,
    pub log_lines: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TxError {
    /// "guard" | "program" | "runtime"
    pub kind: String,
    pub code: Option<u32>,
    pub name: String,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CheckStatus {
    Pass,
    Fail,
    NotReached,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ConstraintResult {
    pub id: String,
    pub status: CheckStatus,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReceiptRecord {
    /// The 192-byte `HDDLRCPT` v2 record exactly as emitted by the guard through `sol_log_data`.
    pub hex: String,
    pub sha256: String,
    pub decoded: ReceiptDecoded,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReceiptDecoded {
    pub version: u8,
    pub status: u8,
    pub asset_id: u32,
    pub nonce: String,
    pub slot: String,
    pub spot_before: String,
    pub spot_after: String,
    pub perp_before_lots: String,
    pub perp_after_lots: String,
    pub quote_before: String,
    pub quote_after: String,
    pub spot_sold_atoms: String,
    pub perp_reduced_lots: String,
    pub atoms_per_lot: String,
    pub exposure_before: String,
    pub exposure_after: String,
    pub equity_after: String,
    pub collateral_after: String,
    pub quote_basis_after: String,
    pub funding_after: String,
    pub equity_before_max: String,
    pub equity_after_min: String,
    pub quote_min_out: String,
}

/// The guard's measured "before" record (`HDDLPRE1`), emitted by `Pre`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PreRecordDecoded {
    pub hex: String,
    pub spot: String,
    pub perp_lots: String,
    pub wallet_quote: String,
    pub collateral: String,
    pub quote_basis: String,
    pub funding: String,
    pub equity: String,
    pub equity_before_max: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Summary {
    /// Always present in the UI next to any count: these describe a fixed, deterministic scenario set.
    pub scope_note: String,
    /// Lanes A, B, B-wide (B with each leg allowed the full headroom) and C, over the scenarios in
    /// which every lane applies (like-for-like).
    pub per_lane: Vec<LaneSummary>,
    /// Attacks on the guard's own transaction frame (lane C only): attempts and rejections.
    pub bypass_attempts: u32,
    pub bypass_rejected: u32,
    pub cost: Cost,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct LaneSummary {
    pub lane: String,
    /// Scenarios in which the lane applies.
    pub scenarios: u32,
    /// Scenarios where a valid execution existed / lane completed it / lane rejected it.
    pub valid_available: u32,
    pub valid_completed: u32,
    pub valid_rejected: u32,
    /// Scenarios where no valid execution existed / lane correctly changed nothing.
    pub invalid_scenarios: u32,
    pub correctly_rejected: u32,
    /// Committed outcomes that broke something the user approved (= leaks + unauthorised changes).
    pub unauthorized_committed: u32,
    pub exposure_leak: u32,
    pub unauthorized_change: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Cost {
    pub lane_a_median_cu: u64,
    pub lane_b_median_cu: u64,
    pub lane_c_median_cu: u64,
    pub guard_overhead_cu_median: u64,
    pub lane_a_tx_bytes: u64,
    pub lane_b_tx_bytes: u64,
    pub lane_c_tx_bytes: u64,
    pub guard_binary_bytes: u64,
    /// Extra signatures caused by the guard (none) and by lane A (a second transaction).
    pub lane_a_extra_fee_lamports: u64,
    pub lane_c_extra_fee_lamports: u64,
}

/// The ordered check catalogue shown for lane C. Order == the guard's evaluation order
/// (`process_instruction`: params -> accounts -> frame/legs -> authorisation -> state -> Post deltas).
pub fn constraint_catalog() -> Vec<ConstraintDef> {
    let d = |id: &str, label: &str, errors: &[&str]| ConstraintDef {
        id: id.into(),
        label: label.into(),
        errors: errors.iter().map(|s| s.to_string()).collect(),
    };
    vec![
        d(
            "accounts",
            "Every account is the authorised one: your signer, wSOL/USDC accounts, Phoenix trader and market, program ids",
            &[
                "BadParams",
                "WrongAccount",
                "MissingSigner",
                "AssetNotFound",
            ],
        ),
        d(
            "shape",
            "Transaction shape: exactly one Pre and one Post (last), top-level, only allow-listed programs",
            &[
                "BadInstruction",
                "NotTopLevel",
                "MissingPost",
                "PostNotLast",
                "PreMismatch",
                "DisallowedInstruction",
                "DuplicateGuard",
            ],
        ),
        d(
            "legs",
            "The legs are the authorised ones: one Jupiter route over your accounts; one reduce-only IOC Phoenix order (right market, side, size, price bound)",
            &[
                "SpotLegMismatch",
                "MissingPhoenixOrder",
                "OrderMismatch",
                "PriceBoundViolated",
            ],
        ),
        d(
            "fresh",
            "Authorisation has not expired",
            &["AuthorizationExpired"],
        ),
        d(
            "lot_size",
            "Quantity is a whole number of Phoenix lots",
            &["LotSizeMismatch"],
        ),
        d(
            "direction",
            "Perp position moves toward zero and never through it",
            &["DirectionViolation"],
        ),
        d(
            "unchanged",
            "On-chain state still equals what you reviewed (spot, perp, wallet USDC)",
            &["StaleSpotState", "StalePerpState", "StaleQuoteState"],
        ),
        d(
            "eligible",
            "The Phoenix account is inside the supported accounting model, and wallet USDC and Phoenix collateral are provably the same dollars",
            &[
                "UnsupportedAccount",
                "QuoteMappingMismatch",
                "HawkeyeFailure",
            ],
        ),
        d(
            "ceiling",
            "The account is not better off than when you reviewed it (the cost allowance cannot silently widen)",
            &["EquityAboveCeiling"],
        ),
        d(
            "spot_delta",
            "Spot changed by exactly the authorised amount",
            &["SpotDeltaMismatch"],
        ),
        d(
            "perp_delta",
            "Perp changed by exactly the authorised lots",
            &["PerpDeltaMismatch"],
        ),
        d(
            "exposure",
            "Net exposure E = S + P is unchanged (aggregate check)",
            &["ExposureInvariantViolated", "Overflow"],
        ),
        d(
            "proceeds",
            "USDC received is at least the authorised minimum",
            &["ProceedsBelowMinimum"],
        ),
        d(
            "cost",
            "Combined unwind cost (spread + fees actually paid) is within your limit",
            &["CostBoundViolated"],
        ),
    ]
}

/// Constraint ids evaluated by `Pre`, in order. Everything else is evaluated by `Post`.
pub const PRE_PHASE: &[&str] = &[
    "accounts",
    "shape",
    "legs",
    "fresh",
    "lot_size",
    "direction",
    "unchanged",
    "eligible",
    "ceiling",
];
