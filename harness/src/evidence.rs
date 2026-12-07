//! Evidence schema `heddle.evidence/1` — the contract between the Rust harness (producer) and the
//! web app (consumer, see `web/lib/evidence.ts`, which mirrors this file with zod).
//!
//! Conventions
//! * Every 64-bit-or-wider integer quantity is serialised as a **decimal string** (JS-safe; parse with `BigInt`).
//!   Small counters (compute units, byte sizes, error codes) are plain JSON numbers.
//! * `dev_fixture` is `false` for real harness output. A bundle with `dev_fixture: true` must never ship.
//! * Nothing in a bundle is hand-written: every record is produced by executing programs in LiteSVM
//!   (provenance `litesvm-local`). Counts in `summary` describe the fixed scenario set only; they are
//!   **not** market statistics and must never be presented as such.
use serde::{Deserialize, Serialize};

pub const SCHEMA: &str = "heddle.evidence/1";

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
    /// Net lots of every *other* Phoenix market of the same trader (0 = none). A non-zero value
    /// after an unwind means an unauthorised position was opened elsewhere.
    pub other_perp_lots: String,
    /// `perp_lots * atoms_per_lot`.
    pub perp_atoms: String,
    /// E = spot_atoms + perp_atoms (net directional exposure).
    pub exposure_atoms: String,
    /// Quote (USDC) token balance in 6-decimal atoms.
    pub quote_atoms: String,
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
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct UnwindOption {
    pub id: String,
    pub label: String,
    pub sell_atoms: String,
    pub reduce_lots: String,
    pub quote_min_out_atoms: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Lane {
    /// "A" separate transactions | "B1" one atomic tx, SDK-default order (min fill 0) |
    /// "B2" one atomic tx with venue-native protections (Phoenix min fill = full size) | "C" Heddle.
    /// Lane C sends exactly the same legs as B1 so any difference is attributable to the guard.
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

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Scenario {
    pub id: String,
    /// "valid" | "market" | "builder" | "state" | "account" | "attack"
    pub group: String,
    pub title: String,
    /// One plain-English sentence a first-time visitor understands.
    pub plain: String,
    /// How the fault is injected, precisely.
    pub technical: String,
    /// Which `setup.options[].id` this scenario unwinds.
    pub option: String,
    /// `true` when the operation is within the user's authorisation (a correct system must commit it).
    pub should_commit: bool,
    /// Honest remark shown in the UI (e.g. where Heddle is stricter than strictly necessary).
    pub note: Option<String>,
    /// Lanes in order A, B1, B2, C (same order as `Bundle.lanes`).
    pub results: Vec<LaneResult>,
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
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// Authorised operation committed with exactly the authorised changes.
    CorrectCommit,
    /// Unauthorised/faulty operation did not change the portfolio.
    CorrectRejection,
    /// Net exposure changed: the user is left with unintended directional risk.
    ExposureLeak,
    /// Net exposure is unchanged but a leg moved by an unauthorised amount.
    UnauthorizedChange,
    /// An authorised operation was rejected.
    WrongRejection,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LaneResult {
    pub lane: String,
    pub outcome: Outcome,
    pub verdict: Verdict,
    /// One line describing what the user is left with.
    pub headline: String,
    pub before: PortfolioState,
    pub after: PortfolioState,
    pub delta: Delta,
    pub txs: Vec<TxRecord>,
    /// Lane C only: the guard's checks in evaluation order with their result. Empty for A/B.
    pub constraints: Vec<ConstraintResult>,
    pub receipt: Option<ReceiptRecord>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Delta {
    pub spot_atoms: String,
    pub perp_atoms: String,
    pub exposure_atoms: String,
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
    /// The 136-byte `HDDLRCPT` record exactly as emitted by the guard through `sol_log_data`.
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
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Summary {
    /// Always present in the UI next to any count: these describe a fixed, deterministic scenario set.
    pub scope_note: String,
    pub per_lane: Vec<LaneSummary>,
    pub cost: Cost,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct LaneSummary {
    pub lane: String,
    pub scenarios: u32,
    pub should_commit: u32,
    pub correct_commit: u32,
    pub wrong_rejection: u32,
    pub should_reject: u32,
    pub correct_rejection: u32,
    pub exposure_leak: u32,
    pub unauthorized_change: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Cost {
    pub lane_b_median_cu: u64,
    pub lane_c_median_cu: u64,
    pub guard_overhead_cu_median: u64,
    pub lane_b_tx_bytes: u64,
    pub lane_c_tx_bytes: u64,
    pub guard_binary_bytes: u64,
    /// Extra signatures / fees caused by the guard (the guard needs no extra signature).
    pub extra_fee_lamports: u64,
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
            &["BadParams", "WrongAccount", "MissingSigner", "AssetNotFound"],
        ),
        d(
            "shape",
            "Transaction shape: exactly one Pre and one Post (last), top-level, only allow-listed programs",
            &["BadInstruction", "NotTopLevel", "MissingPost", "PostNotLast", "PreMismatch", "DisallowedInstruction", "DuplicateGuard"],
        ),
        d(
            "legs",
            "The legs are the authorised ones: one Jupiter route over your accounts; one reduce-only IOC Phoenix order (right market, side, size, price bound)",
            &["SpotLegMismatch", "MissingPhoenixOrder", "OrderMismatch", "PriceBoundViolated"],
        ),
        d("fresh", "Authorisation has not expired", &["AuthorizationExpired"]),
        d("lot_size", "Quantity is a whole number of Phoenix lots", &["LotSizeMismatch"]),
        d("direction", "Perp position moves toward zero and never through it", &["DirectionViolation"]),
        d(
            "unchanged",
            "On-chain state still equals what you reviewed (spot, perp, quote)",
            &["StaleSpotState", "StalePerpState", "StaleQuoteState"],
        ),
        d("spot_delta", "Spot changed by exactly the authorised amount", &["SpotDeltaMismatch"]),
        d("perp_delta", "Perp changed by exactly the authorised lots", &["PerpDeltaMismatch", "HawkeyeFailure"]),
        d("exposure", "Net exposure E = S + P is unchanged (aggregate check)", &["ExposureInvariantViolated", "Overflow"]),
        d("proceeds", "Proceeds are at least the authorised minimum", &["ProceedsBelowMinimum"]),
    ]
}
