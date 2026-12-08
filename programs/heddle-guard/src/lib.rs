//! Heddle guard — portfolio-level execution verification for a matched spot + perp unwind.
//!
//! A successful instruction is not a successful financial outcome. A reduce-only IOC perp order
//! can partially fill and still return `Ok`; a swap can succeed for the wrong size. This program
//! turns the *user's authorization* (the signed [`Params`]) into an on-chain post-condition:
//!
//! ```text
//!   [ComputeBudget*] , Pre , <exactly one Jupiter route + one Phoenix reduce-only IOC order
//!                             + wrap/unwrap/ATA plumbing bound to the user's own accounts> , Post
//! ```
//!
//! * `Pre`  asserts that the live state equals the state the user reviewed (stale-state guard),
//!          that the transaction has exactly this shape and that the two legs are the authorised
//!          ones (see [`verify_frame`], [`verify_phoenix_order`], [`verify_jupiter`]).
//! * `Post` re-reads the live state and requires the *exact* authorized changes:
//!            spot  : S_after = S_before - sell                    (individually)
//!            perp  : P_after = P_before -/+ n, never through zero (individually)
//!            both  : E_after = E_before, E = S + P * atoms_per_lot   (aggregate)
//!            quote : proceeds >= authorized minimum
//!            cost  : USDC equity A = W + C + Q + F (wallet USDC + Phoenix collateral + signed
//!                    quote basis + unsettled funding) >= the authorised floor, i.e. the combined
//!                    unwind cost (paired spread + fees) is within the authorised bound
//!          otherwise it fails and the whole transaction reverts. On success it emits a receipt
//!          record built from the measured state, not from the intent.
//!
//! The program is stateless (no PDA, no rent). The authorization is carried by `Pre` only; `Post`
//! is a single byte and takes its parameters from the unique `Pre` through the instructions
//! sysvar. Both have identical account lists, and each reads the live state itself:
//! token/lamport balances directly, the signed perp position through Phoenix's Hawkeye view
//! program (CPI return data), lot size from Phoenix's PerpAssetMap.
//!
//! All arithmetic is integer and checked. No floating point.
#![allow(unexpected_cfgs)]

extern crate alloc;

use alloc::vec::Vec;

use heddle_ix::{
    GuardError, Params, PreRecord, Receipt, IX_POST, IX_PRE, OP_UNWIND, PARAMS_LEN, RECEIPT_VERSION,
    SPOT_NATIVE_SOL, SPOT_TOKEN,
};
use phoenix_rise::accounts::global_config::GlobalConfig;
use phoenix_rise::accounts::perp_asset_map::PerpAssetMap;
use phoenix_rise::ix::hawkeye::{decode_hawkeye_return, ViewAssetReturn, ViewMarginReturn};
use phoenix_rise::ix::{HawkeyeInstruction, PhoenixInstruction};
use pinocchio::{
    account_info::AccountInfo,
    cpi::{get_return_data, slice_invoke},
    entrypoint,
    instruction::{AccountMeta, Instruction},
    log::sol_log_data,
    program_error::ProgramError,
    pubkey::{find_program_address, Pubkey},
    sysvars::{
        clock::Clock,
        instructions::{Instructions, IntrospectedInstruction},
        Sysvar,
    },
    ProgramResult,
};
use pinocchio_pubkey::pubkey;

// ---- well-known programs (mainnet addresses; also used by the LiteSVM localnet) -----------------
const PHOENIX: Pubkey = pubkey!("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
const HAWKEYE: Pubkey = pubkey!("RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj");
const EMBER: Pubkey = pubkey!("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy");
const JUPITER_V6: Pubkey = pubkey!("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM: Pubkey = pubkey!("11111111111111111111111111111111");
const COMPUTE_BUDGET: Pubkey = pubkey!("ComputeBudget111111111111111111111111111111");
const WSOL: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
const IX_SYSVAR: Pubkey = pubkey!("Sysvar1nstructions1111111111111111111111111");

// ---- account layout (identical for Pre and Post) -----------------------------------------------
const A_AUTHORITY: usize = 0; // signer: the user's wallet
const A_IX_SYSVAR: usize = 1;
const A_SPOT: usize = 2; // canonical ATA: wSOL (native mode) or spot mint (token mode)
const A_QUOTE: usize = 3; // canonical ATA of the quote mint (proceeds)
const A_PHOENIX: usize = 4;
const A_HAWKEYE: usize = 5;
const A_GLOBAL_CONFIG: usize = 6;
const A_ASSET_MAP: usize = 7;
const A_TRADER: usize = 8;
const A_EMBER_STATE: usize = 9; // Ember's state PDA: proves wallet USDC <-> Phoenix collateral is a 1:1 wrap
const A_DYNAMIC: usize = 10; // gti_count x GlobalTraderIndex, then atb_count x ActiveTraderBuffer
const MAX_DYNAMIC: usize = 16;
const SOL_DECIMALS: u8 = 9;
/// Highest priority fee the frame accepts, in micro-lamports per compute unit (<= 0.0007 SOL at 1.4M CU).
const MAX_PRIORITY_MICROLAMPORTS: u64 = 500_000;
const MAX_CU_LIMIT: u32 = 1_400_000;
/// Jupiter Swap v2 route instruction (discriminator); the only layout whose accounts we bind.
const JUPITER_ROUTE: [u8; 8] = [0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14];

// Phoenix `OrderPacketKind` (borsh) variant tags and flags used by `PlaceMarketOrder`.
const ORDER_KIND_IOC: u8 = 2; // PostOnly = 0, Limit = 1, ImmediateOrCancel = 2
const SIDE_BID: u8 = 0;
const SIDE_ASK: u8 = 1;
const ORDER_FLAG_REDUCE_ONLY: u8 = 128;
const SELF_TRADE_ABORT: u8 = 0;
// Phoenix `PlaceMarketOrder` account layout: [program, log_authority, global_config, trader(signer),
// trader_account, perp_asset_map, GTI.., ATB.., orderbook, spline_collection]
const ORD_PROGRAM: usize = 0;
const ORD_GLOBAL_CONFIG: usize = 2;
const ORD_TRADER: usize = 3;
const ORD_TRADER_ACCOUNT: usize = 4;
const ORD_ASSET_MAP: usize = 5;
const ORD_DYNAMIC: usize = 6;

// Phoenix trader account prefix (verified against rise-public state_views.rs):
// discriminant u64 | sequence_number {u64,u64} | key Pubkey | authority Pubkey
const TRADER_AUTHORITY_OFFSET: usize = 8 + 16 + 32;

// SPL token account layout
const TOKEN_ACCOUNT_LEN: usize = 165;

// Ember state account (owned by the Ember program, PDA [phoenix_program_id, "state"]):
// discriminator(8) | authority(32) | usdc_mint(32) | collateral(wrapper)_mint(32) | ... = 136 bytes.
// Layout verified against the pinned Ember binary (fixtures/programs.lock.json) in harness/tests/accounting.rs.
const EMBER_STATE_LEN: usize = 136;
const EMBER_STATE_DISC: [u8; 8] = [0x8e, 0xce, 0x0b, 0xb1, 0x3f, 0x9d, 0x37, 0x62];
const EMBER_USDC_OFFSET: usize = 40;
const EMBER_WRAPPER_OFFSET: usize = 72;

entrypoint!(process_instruction);

#[inline(always)]
fn err(e: GuardError) -> ProgramError {
    ProgramError::Custom(e.code())
}

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    let (&tag, body) = data.split_first().ok_or(err(GuardError::BadInstruction))?;
    if tag != IX_PRE && tag != IX_POST {
        return Err(err(GuardError::BadInstruction));
    }
    if accounts.len() < A_DYNAMIC || accounts[A_IX_SYSVAR].key() != &IX_SYSVAR {
        return Err(err(GuardError::WrongAccount));
    }
    let ixs = Instructions::try_from(&accounts[A_IX_SYSVAR]).map_err(|_| err(GuardError::WrongAccount))?;

    // The authorization lives in Pre only. Post carries no parameters: it takes them from the
    // (unique, sysvar-verified) Pre instruction, so the two halves cannot disagree.
    let params = if tag == IX_PRE {
        Params::decode(body).ok_or(err(GuardError::BadParams))?
    } else {
        if !body.is_empty() {
            return Err(err(GuardError::BadInstruction));
        }
        find_pre_params(&ixs, program_id)?
    };
    validate_params_shape(&params)?;

    let ctx = Ctx::load(accounts, &params)?;
    // Lot size and orderbook come from Phoenix's own market configuration, never from the client.
    let market = market_info(&ctx, &params)?;
    verify_frame(&ixs, program_id, &ctx, &params, &market, tag)?;

    match tag {
        IX_PRE => pre(&ctx, &params, &market),
        _ => post(&ctx, &params, &market),
    }
}

/// Locate the Pre instruction of this program in the transaction and decode its parameters.
fn find_pre_params<T: core::ops::Deref<Target = [u8]>>(
    ixs: &Instructions<T>,
    program_id: &Pubkey,
) -> Result<Params, ProgramError> {
    for i in 0..ixs.num_instructions() as usize {
        let ix = ixs.load_instruction_at(i).map_err(|_| err(GuardError::BadInstruction))?;
        if ix.get_program_id() == program_id {
            let d = ix.get_instruction_data();
            if d.first() == Some(&IX_PRE) {
                return Params::decode(&d[1..]).ok_or(err(GuardError::BadParams));
            }
        }
    }
    Err(err(GuardError::PreMismatch))
}

/// Static sanity on the authorization itself (no chain state needed).
fn validate_params_shape(p: &Params) -> ProgramResult {
    // Only the native-SOL workflow is supported: the spot leg is SOL (9 decimals, pinned here so a builder
    // cannot rescale the lot arithmetic) and token mode is disabled until its mint decimals are read on-chain.
    let ok = p.op == OP_UNWIND
        && p.spot_mode == SPOT_NATIVE_SOL
        && p.spot_decimals == SOL_DECIMALS
        && p.max_basis_bps == 0 // reserved: must be zero until the coherence bound ships
        && (p.gti_count as usize) + (p.atb_count as usize) <= MAX_DYNAMIC
        && p.spot_sell_atoms > 0
        && p.perp_reduce_lots > 0
        && p.perp_price_limit_ticks > 0
        && p.equity_before_max_atoms >= p.equity_after_min_atoms // the cost bound is >= 0
        && (p.spot_mode != SPOT_NATIVE_SOL || p.spot_mint == WSOL);
    if ok {
        Ok(())
    } else {
        Err(err(GuardError::BadParams))
    }
}

// ================================================================================================
// Context: validated accounts
// ================================================================================================
struct Ctx<'a> {
    accounts: &'a [AccountInfo],
}

impl<'a> Ctx<'a> {
    fn authority(&self) -> &'a AccountInfo {
        &self.accounts[A_AUTHORITY]
    }
    fn spot(&self) -> &'a AccountInfo {
        &self.accounts[A_SPOT]
    }
    fn quote(&self) -> &'a AccountInfo {
        &self.accounts[A_QUOTE]
    }
    fn trader(&self) -> &'a AccountInfo {
        &self.accounts[A_TRADER]
    }

    fn load(accounts: &'a [AccountInfo], p: &Params) -> Result<Self, ProgramError> {
        let dynamic = p.gti_count as usize + p.atb_count as usize;
        if accounts.len() != A_DYNAMIC + dynamic {
            return Err(err(GuardError::WrongAccount));
        }
        let authority = &accounts[A_AUTHORITY];
        if !authority.is_signer() {
            return Err(err(GuardError::MissingSigner));
        }
        if accounts[A_IX_SYSVAR].key() != &IX_SYSVAR
            || accounts[A_PHOENIX].key() != &PHOENIX
            || accounts[A_HAWKEYE].key() != &HAWKEYE
        {
            return Err(err(GuardError::WrongAccount));
        }
        // Ember's state PDA, owned by Ember (only Ember could have written the mint mapping in it).
        if accounts[A_EMBER_STATE].key() != &find_program_address(&[PHOENIX.as_ref(), b"state"], &EMBER).0
            || !accounts[A_EMBER_STATE].is_owned_by(&EMBER)
        {
            return Err(err(GuardError::WrongAccount));
        }
        // Every Phoenix account we read must be owned by the Phoenix program: only Phoenix could
        // have written its data, so a client cannot substitute look-alike state.
        for i in [A_GLOBAL_CONFIG, A_ASSET_MAP, A_TRADER].into_iter().chain(A_DYNAMIC..accounts.len()) {
            if !accounts[i].is_owned_by(&PHOENIX) {
                return Err(err(GuardError::WrongAccount));
            }
        }
        // The Phoenix trader must belong to the signing user.
        {
            let d = accounts[A_TRADER]
                .try_borrow_data()
                .map_err(|_| err(GuardError::WrongAccount))?;
            if d.len() < TRADER_AUTHORITY_OFFSET + 32
                || &d[TRADER_AUTHORITY_OFFSET..TRADER_AUTHORITY_OFFSET + 32] != authority.key().as_ref()
            {
                return Err(err(GuardError::WrongAccount));
            }
        }
        // Spot and quote accounts must be the user's canonical associated token accounts.
        let spot_mint = if p.spot_mode == SPOT_NATIVE_SOL { WSOL } else { p.spot_mint };
        if accounts[A_SPOT].key() != &derive_ata(authority.key(), &spot_mint)
            || accounts[A_QUOTE].key() != &derive_ata(authority.key(), &p.quote_mint)
        {
            return Err(err(GuardError::WrongAccount));
        }
        Ok(Self { accounts })
    }
}

fn derive_ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    find_program_address(&[owner.as_ref(), TOKEN.as_ref(), mint.as_ref()], &ATA).0
}

// ================================================================================================
// Transaction shape: Pre first (after ComputeBudget), Post last, only allow-listed legs between.
// ================================================================================================
fn account_key(ix: &IntrospectedInstruction, i: usize) -> Option<Pubkey> {
    ix.get_account_meta_at(i).ok().map(|m| m.key)
}

/// `true` when account `i` of `ix` is exactly `key`.
fn account_is(ix: &IntrospectedInstruction, i: usize, key: &Pubkey) -> bool {
    account_key(ix, i).as_ref() == Some(key)
}

/// Compute-budget instructions are plumbing, but the priority fee is a way to burn the user's SOL before
/// `Pre` ever runs, so it is bounded: price <= `MAX_PRIORITY_MICROLAMPORTS`, limit <= `MAX_CU_LIMIT`; the
/// deprecated `RequestUnits` (which carries an extra fee) is refused.
fn check_compute_budget(ix: &IntrospectedInstruction) -> ProgramResult {
    let d = ix.get_instruction_data();
    let ok = match d.first() {
        Some(1) => d.len() == 5,
        Some(2) => d.len() == 5 && u32::from_le_bytes([d[1], d[2], d[3], d[4]]) <= MAX_CU_LIMIT,
        Some(3) => {
            d.len() == 9 && {
                let mut b = [0u8; 8];
                b.copy_from_slice(&d[1..9]);
                u64::from_le_bytes(b) <= MAX_PRIORITY_MICROLAMPORTS
            }
        }
        Some(4) => d.len() == 5,
        _ => false,
    };
    if ok {
        Ok(())
    } else {
        Err(err(GuardError::DisallowedInstruction))
    }
}

/// What an allow-listed instruction is, for leg counting.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Leg {
    /// Plumbing: compute budget, wrap/unwrap, ATA creation.
    None,
    SpotSwap,
    PerpOrder,
}

fn verify_frame<T: core::ops::Deref<Target = [u8]>>(
    ixs: &Instructions<T>,
    program_id: &Pubkey,
    ctx: &Ctx,
    p: &Params,
    market: &Market,
    tag: u8,
) -> ProgramResult {
    let n = ixs.num_instructions() as usize;
    let cur = ixs.load_current_index() as usize;

    // Must be invoked as a top-level instruction (not via CPI from another program).
    let me = ixs.load_instruction_at(cur).map_err(|_| err(GuardError::NotTopLevel))?;
    if me.get_program_id() != program_id {
        return Err(err(GuardError::NotTopLevel));
    }

    let want_accounts = ctx.accounts.len();
    let (mut pre_idx, mut post_idx) = (None, None);
    for i in 0..n {
        let ix = ixs.load_instruction_at(i).map_err(|_| err(GuardError::BadInstruction))?;
        if ix.get_program_id() != program_id {
            continue;
        }
        let d = ix.get_instruction_data();
        let slot = match d.first() {
            Some(&IX_PRE) if d.len() == 1 + PARAMS_LEN => &mut pre_idx,
            Some(&IX_POST) if d.len() == 1 => &mut post_idx,
            _ => return Err(err(GuardError::BadInstruction)),
        };
        if slot.replace(i).is_some() {
            return Err(err(GuardError::DuplicateGuard));
        }
        // Identical account lists in both halves (the authorization itself exists only in Pre).
        for j in 0..want_accounts {
            let a = ix.get_account_meta_at(j).map_err(|_| err(GuardError::PreMismatch))?;
            if a.key != *ctx.accounts[j].key() {
                return Err(err(GuardError::PreMismatch));
            }
        }
        if ix.get_account_meta_at(want_accounts).is_ok() {
            return Err(err(GuardError::PreMismatch));
        }
    }
    let pre = pre_idx.ok_or(err(GuardError::PreMismatch))?;
    let post = post_idx.ok_or(err(GuardError::MissingPost))?;
    if post != n - 1 {
        return Err(err(GuardError::PostNotLast));
    }
    if pre >= post || cur != if tag == IX_PRE { pre } else { post } {
        return Err(err(GuardError::PreMismatch));
    }

    // Nothing but compute-budget settings may precede Pre.
    for i in 0..pre {
        let ix = ixs.load_instruction_at(i).map_err(|_| err(GuardError::BadInstruction))?;
        if ix.get_program_id() != &COMPUTE_BUDGET {
            return Err(err(GuardError::DisallowedInstruction));
        }
        check_compute_budget(&ix)?;
    }
    // Only allow-listed instructions between Pre and Post, and the two legs must be exactly the
    // authorised ones: one Jupiter route over the user's spot/quote accounts and one Phoenix
    // reduce-only IOC market order for this trader on this market.
    let (mut swaps, mut orders) = (0usize, 0usize);
    for i in pre + 1..post {
        let ix = ixs.load_instruction_at(i).map_err(|_| err(GuardError::BadInstruction))?;
        match check_allowed(&ix, ctx, p, market)? {
            Leg::None => {}
            Leg::SpotSwap => swaps += 1,
            Leg::PerpOrder => orders += 1,
        }
    }
    if swaps != 1 {
        return Err(err(GuardError::SpotLegMismatch));
    }
    if orders == 0 {
        return Err(err(GuardError::MissingPhoenixOrder));
    }
    if orders != 1 {
        return Err(err(GuardError::OrderMismatch));
    }
    Ok(())
}

/// Classify one instruction between Pre and Post; anything not on the list is refused.
fn check_allowed(
    ix: &IntrospectedInstruction,
    ctx: &Ctx,
    p: &Params,
    market: &Market,
) -> Result<Leg, ProgramError> {
    let pid = ix.get_program_id();
    let d = ix.get_instruction_data();
    let denied = || Err(err(GuardError::DisallowedInstruction));
    let user = ctx.authority().key();

    if pid == &COMPUTE_BUDGET {
        check_compute_budget(ix)?;
        return Ok(Leg::None);
    }
    if pid == &JUPITER_V6 {
        verify_jupiter(ix, ctx, p)?;
        return Ok(Leg::SpotSwap);
    }
    if pid == &SYSTEM {
        // Wrapping only: a Transfer funded by the user into the user's own wSOL account.
        let ok = d.len() == 12
            && d[0..4] == [2, 0, 0, 0]
            && account_is(ix, 0, user)
            && account_is(ix, 1, ctx.spot().key());
        return if ok { Ok(Leg::None) } else { denied() };
    }
    if pid == &TOKEN {
        // SyncNative (17) of the user's wSOL account; CloseAccount (9) of the user's own spot or
        // quote account with the lamports returning to the user. No Transfer/Approve/SetAuthority/Burn.
        let ok = d.len() == 1
            && match d[0] {
                17 => account_is(ix, 0, ctx.spot().key()),
                9 => {
                    (account_is(ix, 0, ctx.spot().key()) || account_is(ix, 0, ctx.quote().key()))
                        && account_is(ix, 1, user)
                        && account_is(ix, 2, user)
                }
                _ => false,
            };
        return if ok { Ok(Leg::None) } else { denied() };
    }
    if pid == &ATA {
        // Create (empty data or 0) / CreateIdempotent (1), funded by and owned by the user.
        let shape = d.is_empty() || (d.len() == 1 && d[0] <= 1);
        // only the user's two canonical accounts, for their own mints (rent for anything else would leave
        // the measured set unnoticed)
        let target = (account_is(ix, 1, ctx.spot().key()) && account_is(ix, 3, &WSOL))
            || (account_is(ix, 1, ctx.quote().key()) && account_is(ix, 3, &p.quote_mint));
        let ok = shape && target && account_is(ix, 0, user) && account_is(ix, 2, user);
        return if ok { Ok(Leg::None) } else { denied() };
    }
    if pid == &PHOENIX {
        verify_phoenix_order(ix, ctx, p, market)?;
        return Ok(Leg::PerpOrder);
    }
    denied()
}

/// The spot leg: one Jupiter v6 route instruction, parsed. Pinned layout (Swap v2 `/build`): accounts
/// `[0]` the user (signer), `[1]` the user's wSOL account (source), `[2]` the user's quote account
/// (destination), `[3]` the SOL mint, `[4]` the quote mint; data = discriminator, `in_amount`,
/// `quoted_out`, `slippage_bps` (u16), `platform_fee_bps` (u8), route plan. `in_amount` must equal the
/// authorised sell and no platform fee may be taken. Other route layouts are refused (`SpotLegMismatch`).
/// The route plan's internal hops are not parsed: its *outcome* is what `Post` verifies.
fn verify_jupiter(ix: &IntrospectedInstruction, ctx: &Ctx, p: &Params) -> ProgramResult {
    let d = ix.get_instruction_data();
    let mut inb = [0u8; 8];
    let shape = d.len() >= 27 && d[0..8] == JUPITER_ROUTE;
    if shape {
        inb.copy_from_slice(&d[8..16]);
    }
    let signer = ix.get_account_meta_at(0).map(|m| m.key == *ctx.authority().key() && m.is_signer());
    let ok = shape
        && signer == Ok(true)
        && u64::from_le_bytes(inb) == p.spot_sell_atoms
        && d[26] == 0
        && account_is(ix, 1, ctx.spot().key())
        && account_is(ix, 2, ctx.quote().key())
        && account_is(ix, 3, &WSOL)
        && account_is(ix, 4, &p.quote_mint);
    if ok {
        Ok(())
    } else {
        Err(err(GuardError::SpotLegMismatch))
    }
}

/// Minimal reader over borsh-encoded instruction data.
struct Reader<'a> {
    d: &'a [u8],
    i: usize,
}

impl<'a> Reader<'a> {
    fn new(d: &'a [u8]) -> Self {
        Self { d, i: 0 }
    }
    fn u8(&mut self) -> Option<u8> {
        let v = *self.d.get(self.i)?;
        self.i += 1;
        Some(v)
    }
    fn u64(&mut self) -> Option<u64> {
        let s = self.d.get(self.i..self.i + 8)?;
        self.i += 8;
        let mut b = [0u8; 8];
        b.copy_from_slice(s);
        Some(u64::from_le_bytes(b))
    }
    /// borsh `Option<u64>`: tag byte 0 = None, 1 = Some.
    fn opt_u64(&mut self) -> Option<Option<u64>> {
        match self.u8()? {
            0 => Some(None),
            1 => Some(Some(self.u64()?)),
            _ => None,
        }
    }
    fn skip(&mut self, n: usize) -> Option<()> {
        self.d.get(self.i..self.i + n)?;
        self.i += n;
        Some(())
    }
    fn at_end(&self) -> bool {
        self.i == self.d.len()
    }
}

/// The perp leg: exactly one Phoenix `PlaceMarketOrder`, parsed field by field.
///
/// * kind = immediate-or-cancel (nothing can rest on the book), reduce-only flag set,
/// * side = the reducing side for the authorised position, size = exactly `perp_reduce_lots`,
/// * a limit price must be present and within the authorised bound (an IOC never fills beyond it),
/// * no quote-lot sizing, no cancelling of the user's other orders, self-trades abort,
/// * accounts = this user, this trader account, this asset map, this market's orderbook + spline.
fn verify_phoenix_order(
    ix: &IntrospectedInstruction,
    ctx: &Ctx,
    p: &Params,
    market: &Market,
) -> ProgramResult {
    let mismatch = || err(GuardError::OrderMismatch);
    let d = ix.get_instruction_data();
    if d.len() < 8 || d[0..8] != PhoenixInstruction::PlaceMarketOrder.discriminant() {
        // Limit orders, deposits, withdrawals, cancels, ... have no place in an unwind.
        return Err(err(GuardError::DisallowedInstruction));
    }
    let mut r = Reader::new(&d[8..]);
    if r.u8().ok_or_else(mismatch)? != ORDER_KIND_IOC {
        return Err(mismatch());
    }
    let side = r.u8().ok_or_else(mismatch)?;
    let price = r.opt_u64().ok_or_else(mismatch)?.ok_or_else(mismatch)?;
    let base_lots = r.u64().ok_or_else(mismatch)?;
    if r.opt_u64().ok_or_else(mismatch)?.is_some() {
        return Err(mismatch()); // quote-lot sizing is not authorised
    }
    r.u64().ok_or_else(mismatch)?; // min_base_lots_to_fill: any (the post-state check is authoritative)
    r.u64().ok_or_else(mismatch)?; // min_quote_lots_to_fill
    if r.u8().ok_or_else(mismatch)? != SELF_TRADE_ABORT {
        return Err(mismatch());
    }
    r.opt_u64().ok_or_else(mismatch)?; // match_limit
    r.skip(16).ok_or_else(mismatch)?; // client_order_id
    r.opt_u64().ok_or_else(mismatch)?; // last_valid_slot
    if r.u8().ok_or_else(mismatch)? != ORDER_FLAG_REDUCE_ONLY {
        return Err(mismatch());
    }
    if r.u8().ok_or_else(mismatch)? != 0 {
        return Err(mismatch()); // cancel_existing would alter the user's other open orders
    }
    if !r.at_end() {
        return Err(mismatch());
    }

    // Direction and size: reduce toward zero by exactly the authorised lots.
    let reducing_side = if p.expected_perp_before < 0 { SIDE_BID } else { SIDE_ASK };
    if side != reducing_side || base_lots != p.perp_reduce_lots {
        return Err(mismatch());
    }
    // Worst acceptable price (buying to close a short: at most the bound; selling to close a long: at least).
    let within = if side == SIDE_BID {
        price <= p.perp_price_limit_ticks
    } else {
        price >= p.perp_price_limit_ticks
    };
    if !within {
        return Err(err(GuardError::PriceBoundViolated));
    }

    // Accounts: exact list, bound to the user's own trader and this market.
    let dynamic = &ctx.accounts[A_DYNAMIC..];
    let book = ORD_DYNAMIC + dynamic.len();
    let ok = account_is(ix, ORD_PROGRAM, &PHOENIX)
        && account_is(ix, ORD_GLOBAL_CONFIG, ctx.accounts[A_GLOBAL_CONFIG].key())
        && account_is(ix, ORD_TRADER, ctx.authority().key())
        && account_is(ix, ORD_TRADER_ACCOUNT, ctx.trader().key())
        && account_is(ix, ORD_ASSET_MAP, ctx.accounts[A_ASSET_MAP].key())
        && dynamic.iter().enumerate().all(|(i, a)| account_is(ix, ORD_DYNAMIC + i, a.key()))
        && account_is(ix, book, &market.orderbook)
        && account_is(ix, book + 1, &find_program_address(&[b"spline", market.orderbook.as_ref()], &PHOENIX).0)
        && ix.get_account_meta_at(book + 2).is_err();
    if ok {
        Ok(())
    } else {
        Err(mismatch())
    }
}

// ================================================================================================
// Live-state readers
// ================================================================================================

/// Token amount of an associated token account; 0 if it does not exist yet.
fn token_amount(acc: &AccountInfo, owner: &Pubkey, mint: &Pubkey) -> Result<u64, ProgramError> {
    if acc.is_owned_by(&SYSTEM) && acc.data_len() == 0 {
        return Ok(0);
    }
    if !acc.is_owned_by(&TOKEN) {
        return Err(err(GuardError::WrongAccount));
    }
    let d = acc.try_borrow_data().map_err(|_| err(GuardError::WrongAccount))?;
    if d.len() < TOKEN_ACCOUNT_LEN || d[0..32] != mint[..] || d[32..64] != owner[..] || d[108] != 1 {
        return Err(err(GuardError::WrongAccount));
    }
    // no delegate and no close authority: nobody but the owner can move or close these accounts
    if d[72..76] != [0, 0, 0, 0] || d[129..133] != [0, 0, 0, 0] {
        return Err(err(GuardError::WrongAccount));
    }
    let mut b = [0u8; 8];
    b.copy_from_slice(&d[64..72]);
    Ok(u64::from_le_bytes(b))
}

/// The spot exposure under the supported accounting model (see `heddle_ix::SPOT_NATIVE_SOL`).
fn spot_exposure(ctx: &Ctx, p: &Params) -> Result<u64, ProgramError> {
    let owner = ctx.authority().key();
    if p.spot_mode == SPOT_TOKEN {
        return token_amount(ctx.spot(), owner, &p.spot_mint);
    }
    // Native SOL: lamports across {wallet, canonical wSOL ATA, canonical quote ATA}. Both token
    // accounts are validated (or absent) so lamports cannot hide in an unrelated account.
    token_amount(ctx.spot(), owner, &WSOL)?;
    token_amount(ctx.quote(), owner, &p.quote_mint)?;
    ctx.authority()
        .lamports()
        .checked_add(ctx.spot().lamports())
        .and_then(|v| v.checked_add(ctx.quote().lamports()))
        .ok_or(err(GuardError::Overflow))
}

fn quote_amount(ctx: &Ctx, p: &Params) -> Result<u64, ProgramError> {
    token_amount(ctx.quote(), ctx.authority().key(), &p.quote_mint)
}

/// Run one Hawkeye view over the user's trader and return its verified return data.
fn hawkeye_view(ctx: &Ctx, data: &[u8]) -> Result<Vec<u8>, ProgramError> {
    let a = ctx.accounts;
    let dynamic = &a[A_DYNAMIC..];
    let mut metas: Vec<AccountMeta> = Vec::with_capacity(4 + dynamic.len());
    let mut infos: Vec<&AccountInfo> = Vec::with_capacity(5 + dynamic.len());
    // Order mandated by Hawkeye: phoenix, global_config, GTI.., ATB.., perp_asset_map, trader.
    for acc in [&a[A_PHOENIX], &a[A_GLOBAL_CONFIG]].into_iter().chain(dynamic.iter()) {
        metas.push(AccountMeta::readonly(acc.key()));
        infos.push(acc);
    }
    for acc in [&a[A_ASSET_MAP], &a[A_TRADER]] {
        metas.push(AccountMeta::readonly(acc.key()));
        infos.push(acc);
    }
    infos.push(&a[A_HAWKEYE]);

    let ix = Instruction { program_id: &HAWKEYE, data, accounts: &metas };
    slice_invoke(&ix, &infos).map_err(|_| err(GuardError::HawkeyeFailure))?;
    let rd = get_return_data().ok_or(err(GuardError::HawkeyeFailure))?;
    if rd.program_id() != &HAWKEYE {
        return Err(err(GuardError::HawkeyeFailure));
    }
    Ok(rd.as_slice().to_vec())
}

/// One consistent reading of everything the conditions need. All quote-side values are USDC atoms
/// (Phoenix quote lot == 1 atom of the 6-decimal quote token; see docs/ACCOUNTING.md).
struct Snapshot {
    /// Spot exposure under the authorised accounting mode (lamports or token atoms).
    spot: u64,
    /// W: wallet USDC (canonical associated token account of the authorised quote mint).
    wallet_quote: u64,
    /// P: signed SOL-PERP position in base lots.
    base_lots: i64,
    /// C: Phoenix collateral (deposited USDC, realised P&L and fees, settled funding).
    collateral: i64,
    /// Q: signed quote basis of the open position (virtual quote lots).
    basis: i64,
    /// F: unsettled funding.
    funding: i64,
    /// A = W + C + Q + F.
    equity: i64,
    /// `true` when the Phoenix account is inside the supported accounting model.
    supported: bool,
}

/// Is the trader inside the smallest model we can prove (docs/ACCOUNTING.md §Eligibility)?
/// The trader account the order targets (owner- and authority-checked in `Ctx::load`) holds exactly
/// the supported position (none once fully closed), no other market contributes margin or funding,
/// no spot collateral is credited inside Phoenix, it is not liquidatable and no stale basis lingers.
fn supported_account(m: &ViewMarginReturn, a: &ViewAssetReturn) -> bool {
    let flat = a.base_lots == 0;
    let eff = (m.collateral_quote_lots as i128)
        + (m.discounted_unrealized_pnl_quote_lots as i128)
        + (m.unsettled_funding_quote_lots as i128);
    m.is_liquidatable == 0
        && m.position_count == if flat { 0 } else { 1 }
        // flat => nothing may linger: a stale virtual quote would be double-counted against collateral
        && (!flat || (a.virtual_quote_lots == 0 && a.unsettled_funding_quote_lots == 0))
        // effective collateral = deposited USDC + discounted uPnL + funding exactly, i.e. no SOL/cbBTC
        // spot collateral is credited inside Phoenix (it would be invisible to the USDC accounting)
        && (m.effective_collateral_quote_lots as i128) == eff
        // every unit of margin and funding belongs to the authorised market
        && m.initial_margin_quote_lots == a.initial_margin_quote_lots
        && m.maintenance_margin_quote_lots == a.maintenance_margin_quote_lots
        && m.unsettled_funding_quote_lots == a.unsettled_funding_quote_lots
}

fn snapshot(ctx: &Ctx, p: &Params) -> Result<Snapshot, ProgramError> {
    let spot = spot_exposure(ctx, p)?;
    let wallet_quote = quote_amount(ctx, p)?;

    let mraw = hawkeye_view(ctx, &HawkeyeInstruction::ViewMargin.discriminant())?;
    let margin: ViewMarginReturn =
        decode_hawkeye_return(&mraw, "view_margin").map_err(|_| err(GuardError::HawkeyeFailure))?;

    let mut data = [0u8; 16];
    data[0..8].copy_from_slice(&HawkeyeInstruction::ViewMarginForAsset.discriminant());
    data[8..12].copy_from_slice(&p.asset_id.to_le_bytes());
    let araw = hawkeye_view(ctx, &data)?;
    let asset: ViewAssetReturn = decode_hawkeye_return(&araw, "view_margin_for_asset")
        .map_err(|_| err(GuardError::HawkeyeFailure))?;
    if asset.asset_id != p.asset_id {
        return Err(err(GuardError::HawkeyeFailure));
    }

    let equity = (wallet_quote as i128)
        .checked_add(margin.collateral_quote_lots as i128)
        .and_then(|v| v.checked_add(asset.virtual_quote_lots as i128))
        .and_then(|v| v.checked_add(asset.unsettled_funding_quote_lots as i128))
        .ok_or(err(GuardError::Overflow))?;
    Ok(Snapshot {
        spot,
        wallet_quote,
        base_lots: asset.base_lots,
        collateral: margin.collateral_quote_lots,
        basis: asset.virtual_quote_lots,
        funding: asset.unsettled_funding_quote_lots,
        equity: i64::try_from(equity).map_err(|_| err(GuardError::Overflow))?,
        supported: supported_account(&margin, &asset),
    })
}

/// Wallet USDC and Phoenix collateral are the same unit only if Ember (Phoenix's USDC proxy) wraps
/// exactly the authorised quote mint into exactly Phoenix's canonical collateral mint. Ember wraps
/// and unwraps the same atomic amount 1:1 (docs.phoenix.trade, Collateral → Ember), and one Phoenix
/// quote lot is one atom of that 6-decimal token; both are exercised against the real binaries.
fn check_quote_mapping(ctx: &Ctx, p: &Params) -> ProgramResult {
    let ember = ctx.accounts[A_EMBER_STATE]
        .try_borrow_data()
        .map_err(|_| err(GuardError::QuoteMappingMismatch))?;
    if ember.len() != EMBER_STATE_LEN || ember[0..8] != EMBER_STATE_DISC {
        return Err(err(GuardError::QuoteMappingMismatch));
    }
    let cfg = ctx.accounts[A_GLOBAL_CONFIG]
        .try_borrow_data()
        .map_err(|_| err(GuardError::WrongAccount))?;
    let cfg = GlobalConfig::try_from_account_bytes(&cfg).map_err(|_| err(GuardError::WrongAccount))?;
    if ember[EMBER_USDC_OFFSET..EMBER_USDC_OFFSET + 32] != p.quote_mint[..]
        || ember[EMBER_WRAPPER_OFFSET..EMBER_WRAPPER_OFFSET + 32] != cfg.canonical_token_mint_key()[..]
    {
        return Err(err(GuardError::QuoteMappingMismatch));
    }
    Ok(())
}

/// Facts about the authorised market, read from Phoenix's own `PerpAssetMap` (never from the client).
struct Market {
    /// Spot atoms per Phoenix base lot: `10^(spot_decimals - base_lot_decimals)`.
    atoms_per_lot: u64,
    /// The market's orderbook account (the account every legitimate order for this asset targets).
    orderbook: Pubkey,
}

fn market_info(ctx: &Ctx, p: &Params) -> Result<Market, ProgramError> {
    let data = ctx.accounts[A_ASSET_MAP]
        .try_borrow_data()
        .map_err(|_| err(GuardError::WrongAccount))?;
    let map = PerpAssetMap::try_from_account_bytes(&data).map_err(|_| err(GuardError::WrongAccount))?;
    let mut found: Option<(i8, Pubkey)> = None;
    for entry in map.iter() {
        let entry = entry.map_err(|_| err(GuardError::WrongAccount))?;
        let params = entry.metadata.static_market_params();
        if params.asset_id() == p.asset_id {
            if !entry.symbol.matches("SOL") {
                return Err(err(GuardError::AssetNotFound)); // the spot leg is SOL: only the SOL market pairs with it
            }
            found = Some((params.base_lot_decimals, params.market_account));
            break;
        }
    }
    let (bld, orderbook) = found.ok_or(err(GuardError::AssetNotFound))?;
    let exp = p.spot_decimals as i32 - bld as i32;
    if !(0..=18).contains(&exp) {
        return Err(err(GuardError::LotSizeMismatch));
    }
    let atoms_per_lot = 10u64.checked_pow(exp as u32).ok_or(err(GuardError::Overflow))?;
    Ok(Market { atoms_per_lot, orderbook })
}

// ================================================================================================
// Pre / Post
// ================================================================================================

/// Authorization-level checks shared by Pre and Post. Returns atoms_per_lot.
fn check_authorization(p: &Params, market: &Market) -> Result<u64, ProgramError> {
    if Clock::get()?.slot > p.valid_until_slot {
        return Err(err(GuardError::AuthorizationExpired));
    }
    let k = market.atoms_per_lot;
    // The authorized spot quantity must be exactly representable as perp lots.
    let implied = (p.perp_reduce_lots as u128).checked_mul(k as u128).ok_or(err(GuardError::Overflow))?;
    if implied != p.spot_sell_atoms as u128 {
        return Err(err(GuardError::LotSizeMismatch));
    }
    // Supported workflow: reduce a SHORT toward zero, never through it (a short must not become a long).
    let p0 = p.expected_perp_before;
    if p0 >= 0 || (p.perp_reduce_lots as u128) > p0.unsigned_abs() as u128 {
        return Err(err(GuardError::DirectionViolation));
    }
    Ok(k)
}

fn expected_perp_after(p: &Params) -> Result<i64, ProgramError> {
    let n = i64::try_from(p.perp_reduce_lots).map_err(|_| err(GuardError::Overflow))?;
    p.expected_perp_before.checked_add(n).ok_or(err(GuardError::Overflow))
}

fn pre(ctx: &Ctx, p: &Params, market: &Market) -> ProgramResult {
    check_authorization(p, market)?;

    let s = snapshot(ctx, p)?;
    // stale-state guard: the live state must be the state the user reviewed
    if s.spot != p.expected_spot_before || s.spot < p.spot_sell_atoms {
        return Err(err(GuardError::StaleSpotState));
    }
    if s.wallet_quote != p.expected_quote_before {
        return Err(err(GuardError::StaleQuoteState));
    }
    if s.base_lots != p.expected_perp_before {
        return Err(err(GuardError::StalePerpState));
    }
    // accounting model: only what we can prove
    if !s.supported {
        return Err(err(GuardError::UnsupportedAccount));
    }
    check_quote_mapping(ctx, p)?;
    // the state must not be *better* than quoted, or the cost allowance would silently widen
    if s.equity > p.equity_before_max_atoms {
        return Err(err(GuardError::EquityAboveCeiling));
    }

    let rec = PreRecord {
        version: 1,
        spot_mode: p.spot_mode,
        asset_id: p.asset_id,
        nonce: p.nonce,
        slot: Clock::get()?.slot,
        spot: s.spot,
        perp_lots: s.base_lots,
        wallet_quote: s.wallet_quote,
        collateral: s.collateral,
        quote_basis: s.basis,
        funding: s.funding,
        equity: s.equity,
        equity_before_max: p.equity_before_max_atoms,
    };
    sol_log_data(&[&rec.encode()]);
    Ok(())
}

fn post(ctx: &Ctx, p: &Params, market: &Market) -> ProgramResult {
    let k = check_authorization(p, market)?;

    let s0 = p.expected_spot_before;
    let q0 = p.expected_quote_before;
    let p0 = p.expected_perp_before;

    let s = snapshot(ctx, p)?;
    let (s1, q1, p1) = (s.spot, s.wallet_quote, s.base_lots);

    // 1. individual legs, exactly as authorized
    if Some(s1) != s0.checked_sub(p.spot_sell_atoms) {
        return Err(err(GuardError::SpotDeltaMismatch));
    }
    if p1 != expected_perp_after(p)? {
        return Err(err(GuardError::PerpDeltaMismatch));
    }
    // 2. aggregate invariant: net directional exposure unchanged (base atoms, i128, checked)
    let exposure = |s: u64, lots: i64| -> Result<i128, ProgramError> {
        (lots as i128)
            .checked_mul(k as i128)
            .and_then(|v| v.checked_add(s as i128))
            .ok_or(err(GuardError::Overflow))
    };
    let (e0, e1) = (exposure(s0, p0)?, exposure(s1, p1)?);
    if e0 != e1 {
        return Err(err(GuardError::ExposureInvariantViolated));
    }
    // 3. proceeds actually received in the designated wallet account
    let need = q0.checked_add(p.quote_min_out_atoms).ok_or(err(GuardError::Overflow))?;
    if q1 < need {
        return Err(err(GuardError::ProceedsBelowMinimum));
    }
    // 4. combined unwind cost: the measured USDC equity may not fall below the authorised floor.
    //    (The wallet, collateral, basis and funding terms are all read from live state here; the
    //    reference price cancels because the net SOL exposure is exactly preserved by check 2.)
    if !s.supported {
        return Err(err(GuardError::UnsupportedAccount));
    }
    check_quote_mapping(ctx, p)?;
    if s.equity < p.equity_after_min_atoms {
        return Err(err(GuardError::CostBoundViolated));
    }

    let receipt = Receipt {
        version: RECEIPT_VERSION,
        status: 1,
        spot_mode: p.spot_mode,
        asset_id: p.asset_id,
        nonce: p.nonce,
        slot: Clock::get()?.slot,
        spot_before: s0,
        spot_after: s1,
        perp_before_lots: p0,
        perp_after_lots: p1,
        quote_before: q0,
        quote_after: q1,
        spot_sold_atoms: s0 - s1,
        perp_reduced_lots: p.perp_reduce_lots,
        atoms_per_lot: k,
        exposure_before: e0,
        exposure_after: e1,
        equity_after: s.equity,
        collateral_after: s.collateral,
        quote_basis_after: s.basis,
        funding_after: s.funding,
        equity_before_max: p.equity_before_max_atoms,
        equity_after_min: p.equity_after_min_atoms,
        quote_min_out: p.quote_min_out_atoms,
    };
    sol_log_data(&[&receipt.encode()]);
    Ok(())
}
