//! Heddle guard wire format, shared by the on-chain program, the Rust test harness
//! and (mirrored by hand, with a conformance test) the TypeScript client.
//!
//! No Solana dependencies on purpose: this crate is the specification of what the user
//! authorizes. Everything is fixed-width little-endian integers; there is no floating
//! point anywhere in the authoritative path.
#![no_std]

/// `Pre` instruction tag: asserts the quote-time state and registers the operation.
pub const IX_PRE: u8 = 0;
/// `Post` instruction tag: verifies the final state against the authorization.
pub const IX_POST: u8 = 1;

/// Wire-format version. v2 adds `perp_price_limit_ticks` (the authorised worst perp price).
pub const PARAMS_VERSION: u8 = 2;

/// Operation kinds. Only the matched unwind is implemented in v1.
pub const OP_UNWIND: u8 = 1;

/// Spot accounting models.
/// `SPOT_TOKEN`: exposure = token amount of the user's canonical ATA for `spot_mint`.
/// `SPOT_NATIVE_SOL`: exposure = lamports of {wallet, canonical wSOL ATA, canonical quote ATA}.
///   Wrapping, unwrapping, ATA rent and account creation move lamports *between* these
///   accounts and are therefore exposure-neutral; the transaction fee is debited before the
///   first instruction runs, so it is never part of the measured delta.
pub const SPOT_TOKEN: u8 = 0;
pub const SPOT_NATIVE_SOL: u8 = 1;

pub const PARAMS_LEN: usize = 148;
/// `Pre` instruction data: tag + params.
pub const IX_DATA_LEN: usize = 1 + PARAMS_LEN;
/// `Post` instruction data: the tag only. Its parameters are read from the unique `Pre`
/// instruction through the instructions sysvar, so the two halves cannot disagree.
pub const POST_DATA_LEN: usize = 1;

/// The authorization a user signs. It is carried by `Pre`; `Post` reads it from there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Params {
    pub version: u8,
    pub op: u8,
    pub spot_mode: u8,
    /// Decimals of the spot asset (9 for SOL / wSOL).
    pub spot_decimals: u8,
    /// Phoenix perp asset id (market).
    pub asset_id: u32,
    pub gti_count: u8,
    pub atb_count: u8,
    /// Reserved for the cross-venue price-coherence bound (0 = disabled).
    pub max_basis_bps: u16,
    /// Operation id, echoed into the receipt.
    pub nonce: u64,
    /// Last slot at which this authorization is valid.
    pub valid_until_slot: u64,
    /// State the user reviewed. Must match on-chain state exactly at `Pre`.
    pub expected_spot_before: u64,
    pub expected_perp_before: i64,
    pub expected_quote_before: u64,
    /// Exact spot amount to be sold (atoms of the spot asset).
    pub spot_sell_atoms: u64,
    /// Exact perp reduction (base lots), toward zero, never through it.
    pub perp_reduce_lots: u64,
    /// Minimum quote-token proceeds (atoms of the quote mint).
    pub quote_min_out_atoms: u64,
    /// Worst perp price the user authorises, in Phoenix ticks. The Phoenix order's own limit price
    /// must be no higher than this when buying (reducing a short) and no lower when selling
    /// (reducing a long). An IOC order never fills beyond its limit, so this bounds the fill price.
    pub perp_price_limit_ticks: u64,
    pub spot_mint: [u8; 32],
    pub quote_mint: [u8; 32],
}

fn put_u64(buf: &mut [u8], at: usize, v: u64) {
    buf[at..at + 8].copy_from_slice(&v.to_le_bytes());
}
fn put_i64(buf: &mut [u8], at: usize, v: i64) {
    buf[at..at + 8].copy_from_slice(&v.to_le_bytes());
}
fn get_u64(buf: &[u8], at: usize) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&buf[at..at + 8]);
    u64::from_le_bytes(b)
}
fn get_i64(buf: &[u8], at: usize) -> i64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&buf[at..at + 8]);
    i64::from_le_bytes(b)
}

impl Params {
    /// Layout (byte offsets):
    /// 0 version, 1 op, 2 spot_mode, 3 spot_decimals, 4..8 asset_id, 8 gti_count, 9 atb_count,
    /// 10..12 max_basis_bps, 12..20 nonce, 20..28 valid_until_slot, 28..36 expected_spot_before,
    /// 36..44 expected_perp_before, 44..52 expected_quote_before, 52..60 spot_sell_atoms,
    /// 60..68 perp_reduce_lots, 68..76 quote_min_out_atoms, 76..84 perp_price_limit_ticks,
    /// 84..116 spot_mint, 116..148 quote_mint.
    pub fn encode(&self) -> [u8; PARAMS_LEN] {
        let mut b = [0u8; PARAMS_LEN];
        b[0] = self.version;
        b[1] = self.op;
        b[2] = self.spot_mode;
        b[3] = self.spot_decimals;
        b[4..8].copy_from_slice(&self.asset_id.to_le_bytes());
        b[8] = self.gti_count;
        b[9] = self.atb_count;
        b[10..12].copy_from_slice(&self.max_basis_bps.to_le_bytes());
        put_u64(&mut b, 12, self.nonce);
        put_u64(&mut b, 20, self.valid_until_slot);
        put_u64(&mut b, 28, self.expected_spot_before);
        put_i64(&mut b, 36, self.expected_perp_before);
        put_u64(&mut b, 44, self.expected_quote_before);
        put_u64(&mut b, 52, self.spot_sell_atoms);
        put_u64(&mut b, 60, self.perp_reduce_lots);
        put_u64(&mut b, 68, self.quote_min_out_atoms);
        put_u64(&mut b, 76, self.perp_price_limit_ticks);
        b[84..116].copy_from_slice(&self.spot_mint);
        b[116..148].copy_from_slice(&self.quote_mint);
        b
    }

    /// Strict decode: exact length, supported version.
    pub fn decode(b: &[u8]) -> Option<Self> {
        if b.len() != PARAMS_LEN || b[0] != PARAMS_VERSION {
            return None;
        }
        let mut spot_mint = [0u8; 32];
        spot_mint.copy_from_slice(&b[84..116]);
        let mut quote_mint = [0u8; 32];
        quote_mint.copy_from_slice(&b[116..148]);
        Some(Self {
            version: b[0],
            op: b[1],
            spot_mode: b[2],
            spot_decimals: b[3],
            asset_id: u32::from_le_bytes([b[4], b[5], b[6], b[7]]),
            gti_count: b[8],
            atb_count: b[9],
            max_basis_bps: u16::from_le_bytes([b[10], b[11]]),
            nonce: get_u64(b, 12),
            valid_until_slot: get_u64(b, 20),
            expected_spot_before: get_u64(b, 28),
            expected_perp_before: get_i64(b, 36),
            expected_quote_before: get_u64(b, 44),
            spot_sell_atoms: get_u64(b, 52),
            perp_reduce_lots: get_u64(b, 60),
            quote_min_out_atoms: get_u64(b, 68),
            perp_price_limit_ticks: get_u64(b, 76),
            spot_mint,
            quote_mint,
        })
    }
}

/// Guard errors, surfaced as `ProgramError::Custom(code)`.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GuardError {
    BadInstruction = 6000,
    BadParams = 6001,
    NotTopLevel = 6002,
    MissingPost = 6003,
    PostNotLast = 6004,
    PreMismatch = 6005,
    DisallowedInstruction = 6006,
    WrongAccount = 6007,
    MissingSigner = 6008,
    AuthorizationExpired = 6009,
    StaleSpotState = 6010,
    StalePerpState = 6011,
    StaleQuoteState = 6012,
    LotSizeMismatch = 6013,
    DirectionViolation = 6014,
    SpotDeltaMismatch = 6015,
    PerpDeltaMismatch = 6016,
    ExposureInvariantViolated = 6017,
    ProceedsBelowMinimum = 6018,
    HawkeyeFailure = 6019,
    AssetNotFound = 6020,
    Overflow = 6021,
    DuplicateGuard = 6022,
    MissingPhoenixOrder = 6023,
    /// The Phoenix order is not the authorised one (kind, side, size, flags, accounts or market).
    OrderMismatch = 6024,
    /// The Phoenix order's limit price is looser than the authorised perp price bound.
    PriceBoundViolated = 6025,
    /// The spot leg is not exactly one Jupiter route touching the authorised spot and quote accounts.
    SpotLegMismatch = 6026,
}

impl GuardError {
    pub const fn code(self) -> u32 {
        self as u32
    }
    pub fn from_code(code: u32) -> Option<Self> {
        use GuardError::*;
        Some(match code {
            6000 => BadInstruction,
            6001 => BadParams,
            6002 => NotTopLevel,
            6003 => MissingPost,
            6004 => PostNotLast,
            6005 => PreMismatch,
            6006 => DisallowedInstruction,
            6007 => WrongAccount,
            6008 => MissingSigner,
            6009 => AuthorizationExpired,
            6010 => StaleSpotState,
            6011 => StalePerpState,
            6012 => StaleQuoteState,
            6013 => LotSizeMismatch,
            6014 => DirectionViolation,
            6015 => SpotDeltaMismatch,
            6016 => PerpDeltaMismatch,
            6017 => ExposureInvariantViolated,
            6018 => ProceedsBelowMinimum,
            6019 => HawkeyeFailure,
            6020 => AssetNotFound,
            6021 => Overflow,
            6022 => DuplicateGuard,
            6023 => MissingPhoenixOrder,
            6024 => OrderMismatch,
            6025 => PriceBoundViolated,
            6026 => SpotLegMismatch,
            _ => return None,
        })
    }
    pub const fn name(self) -> &'static str {
        use GuardError::*;
        match self {
            BadInstruction => "BadInstruction",
            BadParams => "BadParams",
            NotTopLevel => "NotTopLevel",
            MissingPost => "MissingPost",
            PostNotLast => "PostNotLast",
            PreMismatch => "PreMismatch",
            DisallowedInstruction => "DisallowedInstruction",
            WrongAccount => "WrongAccount",
            MissingSigner => "MissingSigner",
            AuthorizationExpired => "AuthorizationExpired",
            StaleSpotState => "StaleSpotState",
            StalePerpState => "StalePerpState",
            StaleQuoteState => "StaleQuoteState",
            LotSizeMismatch => "LotSizeMismatch",
            DirectionViolation => "DirectionViolation",
            SpotDeltaMismatch => "SpotDeltaMismatch",
            PerpDeltaMismatch => "PerpDeltaMismatch",
            ExposureInvariantViolated => "ExposureInvariantViolated",
            ProceedsBelowMinimum => "ProceedsBelowMinimum",
            HawkeyeFailure => "HawkeyeFailure",
            AssetNotFound => "AssetNotFound",
            Overflow => "Overflow",
            DuplicateGuard => "DuplicateGuard",
            MissingPhoenixOrder => "MissingPhoenixOrder",
            OrderMismatch => "OrderMismatch",
            PriceBoundViolated => "PriceBoundViolated",
            SpotLegMismatch => "SpotLegMismatch",
        }
    }
}

/// Receipt record emitted by `Post` through `sol_log_data` (appears in the transaction logs as
/// `Program data: <base64>`). Receipts are therefore derived from execution evidence, never from
/// the frontend's intended parameters.
pub const RECEIPT_MAGIC: [u8; 8] = *b"HDDLRCPT";
pub const RECEIPT_VERSION: u8 = 1;
pub const RECEIPT_LEN: usize = 8 + 8 + 8 + 8 + 8 * 8 + 8 + 16 + 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Receipt {
    pub version: u8,
    /// 1 = committed (the only status `Post` can emit; failures revert and emit nothing).
    pub status: u8,
    pub spot_mode: u8,
    pub asset_id: u32,
    pub nonce: u64,
    pub slot: u64,
    pub spot_before: u64,
    pub spot_after: u64,
    pub perp_before_lots: i64,
    pub perp_after_lots: i64,
    pub quote_before: u64,
    pub quote_after: u64,
    pub spot_sold_atoms: u64,
    pub perp_reduced_lots: u64,
    pub atoms_per_lot: u64,
    /// Net directional exposure in base atoms: spot + perp_lots * atoms_per_lot.
    pub exposure_before: i128,
    pub exposure_after: i128,
}

impl Receipt {
    /// Layout: magic(8) | version u8, status u8, spot_mode u8, pad u8, asset_id u32 (8) |
    /// nonce u64 | slot u64 | 8 x u64/i64 | atoms_per_lot u64 | exposure_before i128 | exposure_after i128
    pub fn encode(&self) -> [u8; RECEIPT_LEN] {
        let mut b = [0u8; RECEIPT_LEN];
        b[0..8].copy_from_slice(&RECEIPT_MAGIC);
        b[8] = self.version;
        b[9] = self.status;
        b[10] = self.spot_mode;
        b[12..16].copy_from_slice(&self.asset_id.to_le_bytes());
        put_u64(&mut b, 16, self.nonce);
        put_u64(&mut b, 24, self.slot);
        put_u64(&mut b, 32, self.spot_before);
        put_u64(&mut b, 40, self.spot_after);
        put_i64(&mut b, 48, self.perp_before_lots);
        put_i64(&mut b, 56, self.perp_after_lots);
        put_u64(&mut b, 64, self.quote_before);
        put_u64(&mut b, 72, self.quote_after);
        put_u64(&mut b, 80, self.spot_sold_atoms);
        put_u64(&mut b, 88, self.perp_reduced_lots);
        put_u64(&mut b, 96, self.atoms_per_lot);
        b[104..120].copy_from_slice(&self.exposure_before.to_le_bytes());
        b[120..136].copy_from_slice(&self.exposure_after.to_le_bytes());
        b
    }

    pub fn decode(b: &[u8]) -> Option<Self> {
        if b.len() != RECEIPT_LEN || b[0..8] != RECEIPT_MAGIC {
            return None;
        }
        let mut eb = [0u8; 16];
        eb.copy_from_slice(&b[104..120]);
        let mut ea = [0u8; 16];
        ea.copy_from_slice(&b[120..136]);
        Some(Self {
            version: b[8],
            status: b[9],
            spot_mode: b[10],
            asset_id: u32::from_le_bytes([b[12], b[13], b[14], b[15]]),
            nonce: get_u64(b, 16),
            slot: get_u64(b, 24),
            spot_before: get_u64(b, 32),
            spot_after: get_u64(b, 40),
            perp_before_lots: get_i64(b, 48),
            perp_after_lots: get_i64(b, 56),
            quote_before: get_u64(b, 64),
            quote_after: get_u64(b, 72),
            spot_sold_atoms: get_u64(b, 80),
            perp_reduced_lots: get_u64(b, 88),
            atoms_per_lot: get_u64(b, 96),
            exposure_before: i128::from_le_bytes(eb),
            exposure_after: i128::from_le_bytes(ea),
        })
    }
}

/// Well-known program ids (base58). Single source of truth for harness and TS client; the
/// on-chain program embeds the same values as byte constants.
pub mod ids {
    /// Heddle guard program (devnet deployment address; also used for local LiteSVM runs).
    pub const GUARD: &str = "3p6oKbkC3Ek9dstxLBxUMHZzNia34Dm7oo5Ty7ggYBdL";
    pub const PHOENIX_ETERNAL: &str = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
    pub const HAWKEYE: &str = "RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj";
    pub const JUPITER_V6: &str = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
    pub const TOKEN: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
    pub const ASSOCIATED_TOKEN: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
    pub const SYSTEM: &str = "11111111111111111111111111111111";
    pub const COMPUTE_BUDGET: &str = "ComputeBudget111111111111111111111111111111";
    pub const WSOL_MINT: &str = "So11111111111111111111111111111111111111112";
    pub const USDC_MINT: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    pub const INSTRUCTIONS_SYSVAR: &str = "Sysvar1nstructions1111111111111111111111111";
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;

    fn sample() -> Params {
        Params {
            version: PARAMS_VERSION,
            op: OP_UNWIND,
            spot_mode: SPOT_NATIVE_SOL,
            spot_decimals: 9,
            asset_id: 7,
            gti_count: 1,
            atb_count: 2,
            max_basis_bps: 25,
            nonce: 0xDEAD_BEEF_0123_4567,
            valid_until_slot: 123_456_789,
            expected_spot_before: 100_000_000_000,
            expected_perp_before: -10_000,
            expected_quote_before: 42,
            spot_sell_atoms: 50_000_000_000,
            perp_reduce_lots: 5_000,
            quote_min_out_atoms: 7_000_000,
            perp_price_limit_ticks: 5_960_000,
            spot_mint: [1; 32],
            quote_mint: [2; 32],
        }
    }

    #[test]
    fn params_roundtrip_and_len() {
        let p = sample();
        let e = p.encode();
        assert_eq!(e.len(), PARAMS_LEN);
        assert_eq!(Params::decode(&e), Some(p));
    }

    #[test]
    fn params_rejects_bad_len_and_version() {
        let e = sample().encode();
        assert!(Params::decode(&e[..PARAMS_LEN - 1]).is_none());
        let mut bad = e;
        bad[0] = 9;
        assert!(Params::decode(&bad).is_none());
    }

    #[test]
    fn receipt_roundtrip() {
        let r = Receipt {
            version: RECEIPT_VERSION,
            status: 1,
            spot_mode: SPOT_NATIVE_SOL,
            asset_id: 7,
            nonce: 9,
            slot: 10,
            spot_before: 100,
            spot_after: 50,
            perp_before_lots: -10,
            perp_after_lots: -5,
            quote_before: 1,
            quote_after: 2,
            spot_sold_atoms: 50,
            perp_reduced_lots: 5,
            atoms_per_lot: 10,
            exposure_before: 0,
            exposure_after: 0,
        };
        assert_eq!(Receipt::decode(&r.encode()), Some(r));
    }

    #[test]
    fn error_codes_roundtrip() {
        for c in 6000..=6026u32 {
            let e = GuardError::from_code(c).expect("code in range");
            assert_eq!(e.code(), c);
            assert!(!e.name().is_empty());
        }
        assert!(GuardError::from_code(5999).is_none());
        assert!(GuardError::from_code(6027).is_none());
    }
}
