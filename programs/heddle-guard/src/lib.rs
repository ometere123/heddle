//! Heddle guard — portfolio-level execution verification for a matched spot + perp unwind.
//!
//! A successful instruction is not a successful financial outcome. A reduce-only IOC perp order
//! can partially fill and still return `Ok`; a swap can succeed for the wrong size. This program
//! turns the *user's authorization* (the signed [`Params`]) into an on-chain post-condition:
//!
//! ```text
//!   [ComputeBudget*] , Pre , <allow-listed legs: Jupiter swap, Phoenix reduce-only order> , Post
//! ```
//!
//! * `Pre`  asserts that the live state equals the state the user reviewed (stale-state guard),
//!          and that the transaction has exactly this shape (see [`verify_frame`]).
//! * `Post` re-reads the live state and requires the *exact* authorized changes:
//!            spot  : S_after = S_before - sell                    (individually)
//!            perp  : P_after = P_before -/+ n, never through zero (individually)
//!            both  : E_after = E_before, E = S + P * atoms_per_lot   (aggregate)
//!            quote : proceeds >= authorized minimum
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
    GuardError, Params, Receipt, IX_POST, IX_PRE, OP_UNWIND, PARAMS_LEN, RECEIPT_VERSION,
    SPOT_NATIVE_SOL, SPOT_TOKEN,
};
use phoenix_rise::accounts::perp_asset_map::PerpAssetMap;
use phoenix_rise::ix::hawkeye::{decode_hawkeye_return, ViewAssetReturn};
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
const A_DYNAMIC: usize = 9; // gti_count x GlobalTraderIndex, then atb_count x ActiveTraderBuffer
const MAX_DYNAMIC: usize = 16;

// Phoenix trader account prefix (verified against rise-public state_views.rs):
// discriminant u64 | sequence_number {u64,u64} | key Pubkey | authority Pubkey
const TRADER_AUTHORITY_OFFSET: usize = 8 + 16 + 32;

// SPL token account layout
const TOKEN_ACCOUNT_LEN: usize = 165;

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
    verify_frame(&ixs, program_id, &ctx, tag)?;

    match tag {
        IX_PRE => pre(&ctx, &params),
        _ => post(&ctx, &params),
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
    let ok = p.op == OP_UNWIND
        && (p.spot_mode == SPOT_TOKEN || p.spot_mode == SPOT_NATIVE_SOL)
        && p.spot_decimals <= 18
        && p.max_basis_bps == 0 // reserved: must be zero until the coherence bound ships
        && (p.gti_count as usize) + (p.atb_count as usize) <= MAX_DYNAMIC
        && p.spot_sell_atoms > 0
        && p.perp_reduce_lots > 0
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

fn ix_has_account(ix: &IntrospectedInstruction, key: &Pubkey) -> bool {
    let mut i = 0;
    while let Ok(m) = ix.get_account_meta_at(i) {
        if &m.key == key {
            return true;
        }
        i += 1;
    }
    false
}

fn verify_frame<T: core::ops::Deref<Target = [u8]>>(
    ixs: &Instructions<T>,
    program_id: &Pubkey,
    ctx: &Ctx,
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
    }
    // Only allow-listed instructions between Pre and Post; at least one Phoenix order must target
    // *this* trader account (binds the verified position to the order that is actually sent).
    let mut phoenix_orders = 0usize;
    for i in pre + 1..post {
        let ix = ixs.load_instruction_at(i).map_err(|_| err(GuardError::BadInstruction))?;
        if check_allowed(&ix, ctx)? {
            phoenix_orders += 1;
        }
    }
    if phoenix_orders == 0 {
        return Err(err(GuardError::MissingPhoenixOrder));
    }
    Ok(())
}

/// Returns `Ok(true)` for a Phoenix order instruction targeting the user's trader account.
fn check_allowed(ix: &IntrospectedInstruction, ctx: &Ctx) -> Result<bool, ProgramError> {
    let pid = ix.get_program_id();
    let d = ix.get_instruction_data();
    let denied = || Err(err(GuardError::DisallowedInstruction));

    if pid == &COMPUTE_BUDGET || pid == &JUPITER_V6 || pid == &HAWKEYE {
        return Ok(false);
    }
    if pid == &SYSTEM {
        // Wrapping only: Transfer (tag 2) funded by the user.
        let is_user_transfer =
            d.len() == 12 && d[0..4] == [2, 0, 0, 0] && account_key(ix, 0).as_ref() == Some(ctx.authority().key());
        return if is_user_transfer { Ok(false) } else { denied() };
    }
    if pid == &TOKEN {
        // SyncNative (17) and CloseAccount (9) only. No Transfer/Approve/SetAuthority/Burn.
        return if d.len() == 1 && (d[0] == 17 || d[0] == 9) { Ok(false) } else { denied() };
    }
    if pid == &ATA {
        // Create (empty data or 0) / CreateIdempotent (1).
        return if d.is_empty() || (d.len() == 1 && d[0] <= 1) { Ok(false) } else { denied() };
    }
    if pid == &PHOENIX {
        let is_order = d.len() >= 8
            && (d[0..8] == PhoenixInstruction::PlaceMarketOrder.discriminant()
                || d[0..8] == PhoenixInstruction::PlaceLimitOrder.discriminant());
        return if is_order && ix_has_account(ix, ctx.trader().key()) { Ok(true) } else { denied() };
    }
    denied()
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

/// Signed perp position (base lots) for `asset_id`, read from Phoenix through Hawkeye.
fn perp_position_lots(ctx: &Ctx, p: &Params) -> Result<i64, ProgramError> {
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

    let mut data = [0u8; 16];
    data[0..8].copy_from_slice(&HawkeyeInstruction::ViewMarginForAsset.discriminant());
    data[8..12].copy_from_slice(&p.asset_id.to_le_bytes());
    let ix = Instruction { program_id: &HAWKEYE, data: &data, accounts: &metas };
    slice_invoke(&ix, &infos).map_err(|_| err(GuardError::HawkeyeFailure))?;

    let rd = get_return_data().ok_or(err(GuardError::HawkeyeFailure))?;
    if rd.program_id() != &HAWKEYE {
        return Err(err(GuardError::HawkeyeFailure));
    }
    let view: ViewAssetReturn = decode_hawkeye_return(rd.as_slice(), "view_margin_for_asset")
        .map_err(|_| err(GuardError::HawkeyeFailure))?;
    if view.asset_id != p.asset_id {
        return Err(err(GuardError::HawkeyeFailure));
    }
    Ok(view.base_lots)
}

/// Spot atoms per Phoenix base lot, read from the on-chain market configuration:
/// `10^(spot_decimals - base_lot_decimals)`. Never taken from the client.
fn atoms_per_lot(ctx: &Ctx, p: &Params) -> Result<u64, ProgramError> {
    let data = ctx.accounts[A_ASSET_MAP]
        .try_borrow_data()
        .map_err(|_| err(GuardError::WrongAccount))?;
    let map = PerpAssetMap::try_from_account_bytes(&data).map_err(|_| err(GuardError::WrongAccount))?;
    let mut base_lot_decimals: Option<i8> = None;
    for entry in map.iter() {
        let entry = entry.map_err(|_| err(GuardError::WrongAccount))?;
        let params = entry.metadata.static_market_params();
        if params.asset_id() == p.asset_id {
            base_lot_decimals = Some(params.base_lot_decimals);
            break;
        }
    }
    let bld = base_lot_decimals.ok_or(err(GuardError::AssetNotFound))? as i32;
    let exp = p.spot_decimals as i32 - bld;
    if !(0..=18).contains(&exp) {
        return Err(err(GuardError::LotSizeMismatch));
    }
    10u64.checked_pow(exp as u32).ok_or(err(GuardError::Overflow))
}

// ================================================================================================
// Pre / Post
// ================================================================================================

/// Authorization-level checks shared by Pre and Post. Returns atoms_per_lot.
fn check_authorization(ctx: &Ctx, p: &Params) -> Result<u64, ProgramError> {
    if Clock::get()?.slot > p.valid_until_slot {
        return Err(err(GuardError::AuthorizationExpired));
    }
    let k = atoms_per_lot(ctx, p)?;
    // The authorized spot quantity must be exactly representable as perp lots.
    let implied = (p.perp_reduce_lots as u128).checked_mul(k as u128).ok_or(err(GuardError::Overflow))?;
    if implied != p.spot_sell_atoms as u128 {
        return Err(err(GuardError::LotSizeMismatch));
    }
    // Reduce toward zero, never through it.
    let p0 = p.expected_perp_before;
    if p0 == 0 || (p.perp_reduce_lots as u128) > p0.unsigned_abs() as u128 {
        return Err(err(GuardError::DirectionViolation));
    }
    Ok(k)
}

fn expected_perp_after(p: &Params) -> Result<i64, ProgramError> {
    let n = i64::try_from(p.perp_reduce_lots).map_err(|_| err(GuardError::Overflow))?;
    let p0 = p.expected_perp_before;
    if p0 < 0 { p0.checked_add(n) } else { p0.checked_sub(n) }.ok_or(err(GuardError::Overflow))
}

fn pre(ctx: &Ctx, p: &Params) -> ProgramResult {
    check_authorization(ctx, p)?;

    let s0 = spot_exposure(ctx, p)?;
    if s0 != p.expected_spot_before || s0 < p.spot_sell_atoms {
        return Err(err(GuardError::StaleSpotState));
    }
    if quote_amount(ctx, p)? != p.expected_quote_before {
        return Err(err(GuardError::StaleQuoteState));
    }
    if perp_position_lots(ctx, p)? != p.expected_perp_before {
        return Err(err(GuardError::StalePerpState));
    }
    Ok(())
}

fn post(ctx: &Ctx, p: &Params) -> ProgramResult {
    let k = check_authorization(ctx, p)?;

    let s0 = p.expected_spot_before;
    let q0 = p.expected_quote_before;
    let p0 = p.expected_perp_before;

    let s1 = spot_exposure(ctx, p)?;
    let q1 = quote_amount(ctx, p)?;
    let p1 = perp_position_lots(ctx, p)?;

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
    // 3. proceeds
    let need = q0.checked_add(p.quote_min_out_atoms).ok_or(err(GuardError::Overflow))?;
    if q1 < need {
        return Err(err(GuardError::ProceedsBelowMinimum));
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
    };
    sol_log_data(&[&receipt.encode()]);
    Ok(())
}
