//! A deterministic LiteSVM world: the REAL deployed Phoenix programs, an initialised exchange,
//! a funded user with an open SOL short, and the Heddle guard program loaded next to them.
use std::path::PathBuf;

use heddle_ix::{
    GuardError, IX_POST, IX_PRE, OP_UNWIND, PARAMS_VERSION, Params, SPOT_NATIVE_SOL, ids,
};
use litesvm::types::{FailedTransactionMetadata, TransactionMetadata};
use phoenix_rise_ix::admin::{MarketConfig, MarketFees};
use phoenix_rise_ix::constants::{get_ember_state_address, get_ember_vault_address};
use phoenix_rise_ix::create_ata::create_associated_token_account_idempotent_ix;
use phoenix_rise_ix::deposit_funds::{DepositFundsParams, create_deposit_funds_ix};
use phoenix_rise_ix::ember_deposit::{EmberDepositParams, create_ember_deposit_ix};
use phoenix_rise_ix::types::Side;
use phoenix_rise_litesvm_test::{
    FixtureActor, FixturePrice, OrderOptions, OrderSize, SdkLocalnetContext, SdkLocalnetProgram,
    SdkLocalnetProgramPaths, sdk_localnet_seed_bytes,
};
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;

use crate::programs::{repo_root, require_so};

pub const SOL_DECIMALS: u8 = 9;
/// Real Phoenix SOL-PERP: `baseLotsDecimals = 2` (read from perp-api.phoenix.trade) => 0.01 SOL/lot.
pub const SOL_BASE_LOT_DECIMALS: i8 = 2;
pub const ATOMS_PER_LOT: u64 = 10_000_000;
pub const USER_SEED: &str = "alice";

pub fn pk(s: &str) -> Pubkey {
    s.parse().expect("valid pubkey")
}
pub fn guard_id() -> Pubkey {
    pk(ids::GUARD)
}
pub fn wsol_mint() -> Pubkey {
    pk(ids::WSOL_MINT)
}
pub fn usdc_mint() -> Pubkey {
    pk(ids::USDC_MINT)
}
pub fn token_program() -> Pubkey {
    pk(ids::TOKEN)
}
pub fn ata_program() -> Pubkey {
    pk(ids::ASSOCIATED_TOKEN)
}
pub fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[owner.as_ref(), token_program().as_ref(), mint.as_ref()],
        &ata_program(),
    )
    .0
}
pub fn ix_sysvar() -> Pubkey {
    pk(ids::INSTRUCTIONS_SYSVAR)
}

/// Where the compiled guard lives (`cargo build-sbf` in programs/heddle-guard).
pub fn guard_so() -> PathBuf {
    if let Ok(p) = std::env::var("HEDDLE_GUARD_SO") {
        return PathBuf::from(p);
    }
    let p = repo_root().join("programs/heddle-guard/target/deploy/heddle_guard.so");
    assert!(
        p.exists(),
        "missing {} — run `cargo build-sbf` in programs/heddle-guard",
        p.display()
    );
    p
}

#[derive(Clone, Debug)]
pub struct PhoenixKeys {
    pub phoenix: Pubkey,
    pub hawkeye: Pubkey,
    pub global_config: Pubkey,
    pub perp_asset_map: Pubkey,
    pub gti: Vec<Pubkey>,
    pub atb: Vec<Pubkey>,
    pub orderbook: Pubkey,
    pub spline: Pubkey,
}

pub struct World {
    pub ctx: SdkLocalnetContext,
    pub user: FixtureActor,
    pub user_key: Keypair,
    pub keys: PhoenixKeys,
    pub sol_asset_id: u32,
    pub mark_usd: f64,
}

/// Result of sending one transaction, normalised for assertions and evidence.
#[derive(Clone, Debug)]
pub struct Sent {
    pub ok: bool,
    pub logs: Vec<String>,
    pub compute_units: u64,
    pub error: Option<String>,
    /// Custom error code of the failing instruction, if any.
    pub custom_code: Option<u32>,
    pub failing_ix: Option<u8>,
    pub guard_error: Option<GuardError>,
    pub tx_bytes: usize,
    /// Fee the runtime charged for this transaction (charged whether it landed or reverted).
    pub fee_lamports: u64,
}

impl Sent {
    pub fn from_ok(m: &TransactionMetadata, tx_bytes: usize) -> Self {
        Sent {
            ok: true,
            logs: m.logs.clone(),
            compute_units: m.compute_units_consumed,
            error: None,
            custom_code: None,
            failing_ix: None,
            guard_error: None,
            tx_bytes,
            fee_lamports: m.fee,
        }
    }
    pub fn from_err(f: &FailedTransactionMetadata, tx_bytes: usize) -> Self {
        use solana_instruction::error::InstructionError;
        use solana_transaction_error::TransactionError;
        let (code, ix) = match &f.err {
            TransactionError::InstructionError(i, InstructionError::Custom(c)) => {
                (Some(*c), Some(*i))
            }
            TransactionError::InstructionError(i, _) => (None, Some(*i)),
            _ => (None, None),
        };
        // Only attribute the custom code to the guard when the *top-level* failing program is the guard
        // (other programs' codes, e.g. Jupiter's 6001, overlap the guard's numbering).
        let top_failed = f.meta.logs.iter().rev().find_map(|l| {
            let (id, _) = l.strip_prefix("Program ")?.split_once(" failed: ")?;
            Some(id.to_string())
        });
        let from_guard = top_failed.as_deref() == Some(ids::GUARD);
        Sent {
            ok: false,
            logs: f.meta.logs.clone(),
            compute_units: f.meta.compute_units_consumed,
            error: Some(format!("{:?}", f.err)),
            custom_code: code,
            failing_ix: ix,
            guard_error: code.filter(|_| from_guard).and_then(GuardError::from_code),
            tx_bytes,
            fee_lamports: f.meta.fee,
        }
    }
}

impl Sent {
    /// All `Program data:` log payloads (what `sol_log_data` emitted), decoded from base64.
    pub fn program_data(&self) -> Vec<Vec<u8>> {
        use base64::Engine;
        self.logs
            .iter()
            .filter_map(|l| l.strip_prefix("Program data: "))
            .filter_map(|b| {
                base64::engine::general_purpose::STANDARD
                    .decode(b.trim())
                    .ok()
            })
            .collect()
    }
    /// The matching-engine response of the Phoenix order in this transaction (what Phoenix itself
    /// reports it filled), read from the `Program return:` log line of the Phoenix program.
    pub fn phoenix_fill(&self) -> Option<phoenix_rise_ix::return_data::MatchingEngineCPIResponse> {
        use base64::Engine;
        let prefix = format!("Program return: {} ", ids::PHOENIX_ETERNAL);
        self.logs.iter().rev().find_map(|l| {
            let b = l.strip_prefix(&prefix)?;
            let raw = base64::engine::general_purpose::STANDARD
                .decode(b.trim())
                .ok()?;
            phoenix_rise_ix::return_data::decode_matching_engine_cpi_response(&raw).ok()
        })
    }
    /// The guard's `Pre` record (measured before-state), if the transaction got that far.
    pub fn pre_record(&self) -> Option<heddle_ix::PreRecord> {
        self.program_data()
            .iter()
            .find_map(|d| heddle_ix::PreRecord::decode(d))
    }
    /// The guard's `Post` receipt (measured after-state), present only if the unwind committed.
    pub fn receipt(&self) -> Option<heddle_ix::Receipt> {
        self.program_data()
            .iter()
            .find_map(|d| heddle_ix::Receipt::decode(d))
    }
}

impl World {
    /// Build the exchange from the real mainnet Phoenix binaries and load the guard.
    ///
    /// `usdc_deposit` is the user's Phoenix collateral (6-decimal atoms of the localnet's fake USDC;
    /// Phoenix collateral is separate from the real-USDC proceeds of the Jupiter leg).
    pub fn new(mark_usd: f64, user_collateral_usdc_atoms: u64) -> Self {
        let paths = SdkLocalnetProgramPaths {
            phoenix_eternal: require_so("phoenix_eternal"),
            ember: require_so("phoenix_ember"),
            hawkeye: Some(require_so("phoenix_hawkeye")),
            flight: Some(require_so("phoenix_flight")),
            flicker: Some(require_so("phoenix_flicker")),
        };
        let sol = MarketConfig::builder()
            .symbol("SOL")
            .base_lot_decimals(SOL_BASE_LOT_DECIMALS)
            .tick_size_in_quote_lots_per_base_lot(100)
            .fees(MarketFees {
                taker_fee_micro: 350,
                maker_fee_micro: 50,
            })
            .open_interest_cap(100_000_000)
            .build()
            .expect("SOL market config");
        let price = FixturePrice {
            value: (mark_usd * 1000.0).round() as u64,
            expo: 3,
        };
        let mut ctx = SdkLocalnetContext::builder(paths)
            .market_with_price(sol, price)
            .extra_program(SdkLocalnetProgram::new(guard_id(), guard_so()))
            .build()
            .expect("build exchange");

        let user = ctx
            .add_actor(USER_SEED, user_collateral_usdc_atoms)
            .expect("add user actor");
        canonicalise_usdc(&mut ctx);
        let user_key = Keypair::new_from_array(sdk_localnet_seed_bytes(
            &ctx.fixture.keypair_base_seed,
            &format!("actor:{USER_SEED}"),
        ));
        assert_eq!(
            user_key.pubkey().to_string(),
            user.pubkey,
            "deterministic key derivation"
        );

        let md = ctx.metadata_unchecked().expect("metadata");
        let k = md.keys();
        let sol_cfg = md.get_market("SOL").expect("SOL market");
        let market = ctx.market("SOL");
        let keys = PhoenixKeys {
            phoenix: pk(ids::PHOENIX_ETERNAL),
            hawkeye: pk(ids::HAWKEYE),
            global_config: pk(&k.global_config),
            perp_asset_map: pk(&k.perp_asset_map),
            gti: k.global_trader_index.iter().map(|s| pk(s)).collect(),
            atb: k.active_trader_buffer.iter().map(|s| pk(s)).collect(),
            orderbook: pk(&market.orderbook),
            spline: pk(&market.spline),
        };
        let sol_asset_id = sol_cfg.asset_id as u32;
        World {
            ctx,
            user,
            user_key,
            keys,
            sol_asset_id,
            mark_usd,
        }
    }

    pub fn user_pk(&self) -> Pubkey {
        self.user_key.pubkey()
    }

    /// Ember's state PDA (`[phoenix_program_id, "state"]` against the Ember program).
    pub fn ember_state(&self) -> Pubkey {
        get_ember_state_address().expect("ember state pda")
    }

    /// Phoenix's wrapped ("canonical") collateral mint; Ember wraps wallet USDC into it 1:1.
    pub fn collateral_mint(&self) -> Pubkey {
        self.ctx.phoenix_collateral_mint()
    }

    /// Set the user's canonical-USDC associated token account to exactly `atoms` (wallet USDC).
    pub fn set_wallet_usdc(&mut self, atoms: u64) {
        let (owner, mint, ata_key) = (self.user_pk(), usdc_mint(), self.user_usdc_ata());
        let mut d = vec![0u8; 165];
        d[0..32].copy_from_slice(mint.as_ref());
        d[32..64].copy_from_slice(owner.as_ref());
        d[64..72].copy_from_slice(&atoms.to_le_bytes());
        d[108] = 1; // initialized
        let lamports = self.ctx.svm.minimum_balance_for_rent_exemption(165);
        self.ctx
            .svm
            .set_account(
                ata_key,
                Account {
                    lamports,
                    data: d,
                    owner: token_program(),
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .expect("set wallet usdc");
    }

    /// Create/overwrite an initialised SPL token account `address` for `owner` holding `atoms`.
    pub fn set_token_account(
        &mut self,
        address: Pubkey,
        owner: &Pubkey,
        mint: &Pubkey,
        atoms: u64,
    ) {
        let mut d = vec![0u8; 165];
        d[0..32].copy_from_slice(mint.as_ref());
        d[32..64].copy_from_slice(owner.as_ref());
        d[64..72].copy_from_slice(&atoms.to_le_bytes());
        d[108] = 1;
        let lamports = self.ctx.svm.minimum_balance_for_rent_exemption(165);
        self.ctx
            .svm
            .set_account(
                address,
                Account {
                    lamports,
                    data: d,
                    owner: token_program(),
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .expect("set token account");
    }

    /// Spot exposure under the guard's native-SOL model: lamports of {wallet, wSOL ATA, USDC ATA}.
    pub fn spot_lamports(&self) -> u64 {
        self.lamports(&self.user_pk())
            + self.lamports(&self.user_wsol_ata())
            + self.lamports(&self.user_usdc_ata())
    }

    /// Deposit `atoms` of wallet USDC into Phoenix collateral through the REAL Ember program and the
    /// REAL Phoenix `DepositFunds`. The wallet must already hold the atoms.
    pub fn deposit_collateral(&mut self, atoms: u64) {
        let user = self.user.clone();
        let (authority, canonical) = (self.user_pk(), self.collateral_mint());
        let wrapper_ata = ata(&authority, &canonical);
        let ixs: Vec<Instruction> = vec![
            create_associated_token_account_idempotent_ix(authority, authority, canonical)
                .expect("ata")
                .into(),
            create_ember_deposit_ix(
                EmberDepositParams::builder()
                    .trader(authority)
                    .usdc_mint(usdc_mint())
                    .canonical_mint(canonical)
                    .trader_usdc_account(self.user_usdc_ata())
                    .trader_phoenix_account(wrapper_ata)
                    .amount(atoms)
                    .build()
                    .expect("ember deposit params"),
            )
            .expect("ember deposit ix")
            .into(),
            create_deposit_funds_ix(
                DepositFundsParams::builder()
                    .trader(authority)
                    .trader_account(self.trader_pk())
                    .canonical_mint(canonical)
                    .global_vault(pk(&self.ctx.fixture.addresses.global_vault))
                    .trader_token_account(wrapper_ata)
                    .global_trader_index(self.keys.gti.clone())
                    .active_trader_buffer(self.keys.atb.clone())
                    .amount(atoms)
                    .build()
                    .expect("deposit funds params"),
            )
            .expect("deposit funds ix")
            .into(),
        ];
        self.ctx.try_send(ixs, &user).expect("deposit collateral");
    }

    /// The USDC-denominated account equity `A = W + C + Q + F` (docs/ACCOUNTING.md), read through
    /// Phoenix's own Hawkeye views: the reference implementation the guard's on-chain code mirrors.
    pub fn equity(&mut self) -> Equity {
        let user = self.user.clone();
        let m = self.ctx.margin(&user).expect("hawkeye margin view");
        let a = self.ctx.position(&user, "SOL").expect("hawkeye asset view");
        let wallet = self.token_amount_or_zero(&self.user_usdc_ata());
        let total = wallet as i128
            + m.collateral_quote_lots as i128
            + a.virtual_quote_lots as i128
            + a.unsettled_funding_quote_lots as i128;
        Equity {
            wallet,
            collateral: m.collateral_quote_lots,
            basis: a.virtual_quote_lots,
            funding: a.unsettled_funding_quote_lots,
            base_lots: a.base_lots,
            total: i64::try_from(total).expect("equity fits i64"),
        }
    }
    pub fn trader_pk(&self) -> Pubkey {
        pk(&self.user.trader_account)
    }
    pub fn user_wsol_ata(&self) -> Pubkey {
        ata(&self.user_pk(), &wsol_mint())
    }
    pub fn user_usdc_ata(&self) -> Pubkey {
        ata(&self.user_pk(), &usdc_mint())
    }

    /// Give the user's wallet exactly `lamports` (system-owned, empty).
    pub fn set_wallet_lamports(&mut self, lamports: u64) {
        let user = self.user_pk();
        self.ctx
            .svm
            .set_account(
                user,
                Account {
                    lamports,
                    data: vec![],
                    owner: pk(ids::SYSTEM),
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .expect("set wallet");
    }

    pub fn lamports(&self, a: &Pubkey) -> u64 {
        self.ctx.svm.get_account(a).map(|x| x.lamports).unwrap_or(0)
    }

    /// Signed SOL-PERP position in base lots, read through Phoenix's Hawkeye view program.
    pub fn position_lots(&mut self) -> i64 {
        let user = self.user.clone();
        self.ctx
            .position(&user, "SOL")
            .expect("hawkeye position")
            .base_lots
    }

    /// Open a short of `lots` base lots by selling into the book (a plain Phoenix IOC order).
    pub fn open_short(&mut self, lots: u64) {
        let user = self.user.clone();
        let ix = self
            .ctx
            .market_order_with(
                &user,
                "SOL",
                Side::Ask,
                OrderSize::BaseLots(lots),
                self.mark_usd * 0.90,
                OrderOptions::default(),
            )
            .expect("build open-short order");
        self.ctx.try_send(vec![ix], &user).expect("open short");
    }

    /// Phoenix reduce-only IOC buy of `lots` with a minimum-fill and a USD price cap.
    pub fn reduce_only_buy(&self, lots: u64, price_cap_usd: f64, min_fill: u64) -> Instruction {
        self.ctx
            .market_order_with(
                &self.user,
                "SOL",
                Side::Bid,
                OrderSize::BaseLots(lots),
                price_cap_usd,
                OrderOptions::default()
                    .reduce_only(true)
                    .min_base_lots_to_fill(min_fill),
            )
            .expect("build reduce-only order")
    }

    /// Accounts for Pre and Post (identical lists, all read-only except the signer flag).
    pub fn guard_metas(&self) -> Vec<AccountMeta> {
        let mut m = vec![
            AccountMeta::new_readonly(self.user_pk(), true),
            AccountMeta::new_readonly(ix_sysvar(), false),
            AccountMeta::new_readonly(self.user_wsol_ata(), false),
            AccountMeta::new_readonly(self.user_usdc_ata(), false),
            AccountMeta::new_readonly(self.keys.phoenix, false),
            AccountMeta::new_readonly(self.keys.hawkeye, false),
            AccountMeta::new_readonly(self.keys.global_config, false),
            AccountMeta::new_readonly(self.keys.perp_asset_map, false),
            AccountMeta::new_readonly(self.trader_pk(), false),
            AccountMeta::new_readonly(self.ember_state(), false),
        ];
        m.extend(
            self.keys
                .gti
                .iter()
                .map(|k| AccountMeta::new_readonly(*k, false)),
        );
        m.extend(
            self.keys
                .atb
                .iter()
                .map(|k| AccountMeta::new_readonly(*k, false)),
        );
        m
    }

    /// The authorization for "sell `lots` of SOL spot and reduce the SOL-PERP short by `lots`".
    pub fn unwind_params(
        &mut self,
        lots: u64,
        quote_min_out: u64,
        valid_for_slots: u64,
        perp_price_limit_ticks: u64,
        max_cost_atoms: i64,
    ) -> Params {
        let slot = self.ctx.svm.get_sysvar::<solana_clock::Clock>().slot;
        let eq = self.equity();
        let perp = eq.base_lots;
        let s0 = self.lamports(&self.user_pk())
            + self.lamports(&self.user_wsol_ata())
            + self.lamports(&self.user_usdc_ata());
        let q0 = self.token_amount_or_zero(&self.user_usdc_ata());
        Params {
            version: PARAMS_VERSION,
            op: OP_UNWIND,
            spot_mode: SPOT_NATIVE_SOL,
            spot_decimals: SOL_DECIMALS,
            asset_id: self.sol_asset_id,
            gti_count: self.keys.gti.len() as u8,
            atb_count: self.keys.atb.len() as u8,
            max_basis_bps: 0,
            nonce: 1,
            valid_until_slot: slot + valid_for_slots,
            // the transaction fee is debited before the first instruction: Pre sees post-fee state
            expected_spot_before: s0 - FEE_LAMPORTS_ONE_SIG,
            expected_perp_before: perp,
            expected_quote_before: q0,
            spot_sell_atoms: lots * ATOMS_PER_LOT,
            perp_reduce_lots: lots,
            quote_min_out_atoms: quote_min_out,
            perp_price_limit_ticks,
            spot_mint: wsol_mint().to_bytes(),
            quote_mint: usdc_mint().to_bytes(),
            // combined-cost condition: the state may not be better than reviewed, and the equity after
            // the unwind may not fall by more than `max_cost_atoms` below it
            equity_before_max_atoms: eq.total,
            equity_after_min_atoms: eq.total - max_cost_atoms,
        }
    }

    pub fn token_amount_or_zero(&self, a: &Pubkey) -> u64 {
        match self.ctx.svm.get_account(a) {
            Some(acc) if acc.data.len() >= 72 && acc.owner == token_program() => {
                u64::from_le_bytes(acc.data[64..72].try_into().unwrap())
            }
            _ => 0,
        }
    }

    pub fn pre_ix(&self, p: &Params) -> Instruction {
        let mut data = vec![IX_PRE];
        data.extend_from_slice(&p.encode());
        Instruction {
            program_id: guard_id(),
            accounts: self.guard_metas(),
            data,
        }
    }
    pub fn post_ix(&self) -> Instruction {
        Instruction {
            program_id: guard_id(),
            accounts: self.guard_metas(),
            data: vec![IX_POST],
        }
    }
}

/// The accounting reading: wallet USDC, Phoenix collateral, signed quote basis, unsettled funding.
/// All values are USDC atoms (one Phoenix quote lot == one atom of the 6-decimal quote token).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Equity {
    pub wallet: u64,
    pub collateral: i64,
    pub basis: i64,
    pub funding: i64,
    pub base_lots: i64,
    /// `wallet + collateral + basis + funding`
    pub total: i64,
}

/// Make the sandbox's Ember wrap the REAL, canonical USDC mint (`EPjFWd...`) instead of the
/// fixture's throw-away lookalike, so that wallet USDC (the Jupiter route's output mint) and Phoenix
/// collateral share one authentic denomination through Ember's 1:1 wrap.
///
/// The fixture initialises Ember with a locally generated 6-decimal mint. Only three accounts
/// reference it: the mint itself, Ember's state (offset 40) and Ember's vault token account
/// (offset 0). We clone the mint to the canonical address and point those two fields at it; every
/// instruction afterwards is the unmodified Ember/Phoenix binary operating on that state.
fn canonicalise_usdc(ctx: &mut SdkLocalnetContext) {
    let fake = ctx.fake_usdc_mint();
    let canonical = usdc_mint();
    let mint = ctx.svm.get_account(&fake).expect("fixture usdc mint");
    ctx.svm
        .set_account(canonical, mint)
        .expect("canonical mint");
    for (addr, off, what) in [
        (
            get_ember_state_address().expect("ember state"),
            40usize,
            "ember state usdc mint",
        ),
        (
            get_ember_vault_address().expect("ember vault"),
            0usize,
            "ember vault mint",
        ),
    ] {
        let mut acc = ctx
            .svm
            .get_account(&addr)
            .unwrap_or_else(|| panic!("{what}: account missing"));
        assert_eq!(
            &acc.data[off..off + 32],
            fake.as_ref(),
            "{what}: unexpected layout"
        );
        acc.data[off..off + 32].copy_from_slice(canonical.as_ref());
        ctx.svm.set_account(addr, acc).expect("patch ember");
    }
}

/// Limit price (Phoenix ticks) of a built `PlaceMarketOrder` instruction.
/// Layout after the 8-byte discriminant: kind u8, side u8, Option<u64> price (tag + 8 bytes).
pub fn order_price_ticks(ix: &Instruction) -> u64 {
    assert_eq!(ix.data[10], 1, "order has no limit price");
    u64::from_le_bytes(ix.data[11..19].try_into().unwrap())
}

/// Address-lookup-table program id.
pub const ALT_PROGRAM: &str = "AddressLookupTab1e1111111111111111111111111";

/// Serialise an active lookup table (`last_extended_slot = 0`, no authority) holding `addresses`.
pub fn alt_account(addresses: &[Pubkey], lamports: u64) -> Account {
    let mut d = vec![0u8; 56];
    d[0..4].copy_from_slice(&1u32.to_le_bytes()); // ProgramState::LookupTable
    d[4..12].copy_from_slice(&u64::MAX.to_le_bytes()); // deactivation_slot: active
    // last_extended_slot = 0, start index = 0, authority = None, padding = 0
    for a in addresses {
        d.extend_from_slice(a.as_ref());
    }
    Account {
        lamports,
        data: d,
        owner: pk(ALT_PROGRAM),
        executable: false,
        rent_epoch: 0,
    }
}

impl World {
    /// Install Heddle's shared lookup table: every non-signer, non-program account the guarded
    /// transaction touches that is NOT specific to one user. Returns the table for `send_v0`.
    ///
    /// Invoked program ids can never live in a lookup table, so they stay static; everything else
    /// (sysvar, Phoenix config/index/buffer/orderbook/spline, mints, ...) moves to one-byte indexes.
    pub fn install_heddle_alt(
        &mut self,
        ixs: &[Instruction],
    ) -> solana_message::AddressLookupTableAccount {
        let user = [
            self.user_pk(),
            self.trader_pk(),
            self.user_wsol_ata(),
            self.user_usdc_ata(),
        ];
        let programs: std::collections::BTreeSet<Pubkey> =
            ixs.iter().map(|i| i.program_id).collect();
        let mut keys: Vec<Pubkey> = vec![];
        for ix in ixs {
            for m in &ix.accounts {
                if m.is_signer
                    || user.contains(&m.pubkey)
                    || programs.contains(&m.pubkey)
                    || keys.contains(&m.pubkey)
                {
                    continue;
                }
                keys.push(m.pubkey);
            }
        }
        let key = Pubkey::find_program_address(&[b"heddle-alt"], &guard_id()).0;
        let lamports = self
            .ctx
            .svm
            .minimum_balance_for_rent_exemption(56 + 32 * keys.len());
        self.ctx
            .svm
            .set_account(key, alt_account(&keys, lamports))
            .expect("set alt");
        solana_message::AddressLookupTableAccount {
            key,
            addresses: keys,
        }
    }

    /// Sign with the user's key and send as a v0 transaction (address-lookup tables optional).
    /// Returns the normalised result; the account state is only changed when `ok`.
    pub fn send_v0(
        &mut self,
        ixs: &[Instruction],
        alts: &[solana_message::AddressLookupTableAccount],
    ) -> Sent {
        use solana_message::{VersionedMessage, v0};
        use solana_transaction::versioned::VersionedTransaction;
        self.ctx.svm.expire_blockhash();
        let bh = self.ctx.svm.latest_blockhash();
        let msg =
            v0::Message::try_compile(&self.user_pk(), ixs, alts, bh).expect("compile v0 message");
        let tx = VersionedTransaction::try_new(VersionedMessage::V0(msg), &[&self.user_key])
            .expect("sign");
        let size = bincode::serialize(&tx).expect("serialize tx").len();
        match self.ctx.svm.send_transaction(tx) {
            Ok(m) => Sent::from_ok(&m, size),
            Err(f) => Sent::from_err(&f, size),
        }
    }
}

/// Base fee: 5,000 lamports per signature; every harness transaction has one signer.
pub const FEE_LAMPORTS_ONE_SIG: u64 = 5_000;
