//! Sandbox export (`sandbox/*.json`) and an independent replay engine that uses ONLY the exported
//! files plus the cached program binaries (no `SdkLocalnetContext`), mirroring what the TypeScript
//! executor must do. See `docs/SANDBOX.md` for the format.
use std::collections::BTreeMap;

use base64::Engine;
use heddle_ix::{
    IX_POST, IX_PRE, OP_UNWIND, PARAMS_VERSION, Params, PreRecord, Receipt, SPOT_NATIVE_SOL, ids,
};
use litesvm::LiteSVM;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::AddressLookupTableAccount;
use solana_pubkey::Pubkey;
use solana_signer::Signer;

use crate::jupiter::Route;
use crate::programs::{read_lock, require_so};
use crate::scenarios::{self as sc, CU_LIMIT, Event, HEADROOM, Setup, Snap, TICK_ATOMS_PER_LOT};
use crate::world::*;

pub const LOTS: [u64; 2] = [200, 400];
/// Generous authorisations stay valid across the clock jumps of the funding conditions.
pub const VALID_FOR_SLOTS: u64 = 100_000;
const LOADER_V3: &str = "BPFLoaderUpgradeab1e11111111111111111111111";
const SYSVAR_OWNER: &str = "Sysvar1111111111111111111111111111111111111";

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(b)
}
fn unb64(s: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode(s)
        .expect("base64")
}
fn sha(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}
fn pks(v: &Value) -> Pubkey {
    pk(v.as_str().expect("string pubkey"))
}
fn u64s(v: &Value) -> u64 {
    v.as_str()
        .map(|s| s.parse().unwrap())
        .or_else(|| v.as_u64())
        .expect("u64")
}

// ---------------------------------------------------------------------------------------------
// limit sets and conditions
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LimitSet {
    Generous,
    TightMinOut,
    TightMaxCost,
    Expired,
    StaleSpot,
}
pub const LIMIT_SETS: [(LimitSet, &str); 5] = [
    (LimitSet::Generous, "generous"),
    (LimitSet::TightMinOut, "tight_min_out"),
    (LimitSet::TightMaxCost, "tight_max_cost"),
    (LimitSet::Expired, "expired"),
    (LimitSet::StaleSpot, "stale_spot"),
];

pub struct Condition {
    pub id: &'static str,
    pub title: &'static str,
    pub plain: &'static str,
    pub events: Vec<Event>,
    pub params: Value,
}

pub fn conditions() -> Vec<Condition> {
    let c = |id, title, plain, events, params| Condition {
        id,
        title,
        plain,
        events,
        params,
    };
    vec![
        c(
            "none",
            "Market as quoted",
            "Nothing moves between review and landing.",
            vec![],
            json!({}),
        ),
        c(
            "thin-book",
            "Thin perp book (partial fill)",
            "Phoenix ask liquidity thins to 30 lots per tick: the IOC order can fill only part.",
            vec![Event::ThinBook(30)],
            json!({"baseLotsPerTick": 30}),
        ),
        c(
            "no-perp-liquidity",
            "No perp liquidity at your price",
            "The Phoenix book moves +10 ticks ($0.10) above every price cap: the order finds nobody to trade with.",
            vec![Event::BookTicks(10)],
            json!({"bookTicks": 10}),
        ),
        c(
            "pool-shift-adverse",
            "Spot pool moves against you",
            "The spot pool price falls 12 bps after the quote.",
            vec![Event::PoolBps(-12)],
            json!({"poolBps": -12}),
        ),
        c(
            "pool-shift-favourable",
            "Spot pool moves in your favour",
            "The spot pool price rises 12 bps after the quote.",
            vec![Event::PoolBps(12)],
            json!({"poolBps": 12}),
        ),
        c(
            "funding-adverse",
            "Funding moves against you",
            "1 h of funding accrues against the short (index $62.50 vs mark $59.58).",
            vec![Event::FundingDrift {
                index_usd: 62.5,
                hours: 1,
            }],
            json!({"indexUsd": 62.5, "hours": 1}),
        ),
        c(
            "funding-favourable",
            "Funding moves in your favour",
            "1 h of funding accrues in favour of the short (index $56.60 vs mark $59.58).",
            vec![Event::FundingDrift {
                index_usd: 56.6,
                hours: 1,
            }],
            json!({"indexUsd": 56.6, "hours": 1}),
        ),
        c(
            "extra-position",
            "Your position changed after review",
            "Another order lands first and adds 150 lots to the short (750 -> 900). The harness has no event that yields UnsupportedAccount; this one yields StalePerpState.",
            vec![Event::ExtraShort(150)],
            json!({"extraShortLots": 150}),
        ),
    ]
}

#[derive(Clone, Copy, Debug)]
pub struct QuoteL {
    pub lots: u64,
    pub out0: u64,
    pub cost0: i64,
    pub last_tick: u64,
}

pub fn in_amount_for(lots: u64) -> u64 {
    lots * ATOMS_PER_LOT
}

/// Quote on the pristine market for `lots` (same recipe as `scenarios::measure_quote`, with the swap
/// amount patched to the quantity).
pub fn measure_quote_lots(route: &Route, lots: u64) -> QuoteL {
    let mut w = sc::build_world(route, &Setup::default());
    let review = Snap::take(&mut w);
    let wide = sc::MARK_TICKS * 105 / 100;
    let mut ixs = vec![sc::compute_budget(CU_LIMIT)];
    ixs.extend(sc::spot_ixs(route, in_amount_for(lots), 0));
    ixs.push(sc::order_ix(&w, lots, wide, 0, true));
    let mut alts = route.alts.clone();
    alts.push(w.install_heddle_alt(&ixs));
    let sent = w.send_v0(&ixs, &alts);
    assert!(sent.ok, "quote execution must succeed: {:?}", sent.error);
    let fill = sent.phoenix_fill().expect("phoenix fill");
    assert_eq!(fill.num_base_lots_out, lots, "quote fills fully");
    let after = Snap::take(&mut w);
    let out0 = after.wallet - review.wallet;
    let cost0 = review.eq.total - after.eq.total;
    QuoteL {
        lots,
        out0,
        cost0,
        last_tick: sc::last_fill_tick(fill.num_quote_lots_in, lots),
    }
}

/// The limit values of a set, derived from the quote. Returns (min_out, max_cost, cap_ticks).
fn limits(q: &QuoteL, ls: LimitSet) -> (u64, i64, u64) {
    let slack = (HEADROOM as u64) / (TICK_ATOMS_PER_LOT * q.lots);
    let cap = q.last_tick + slack;
    let min_out = if ls == LimitSet::TightMinOut {
        q.out0 + 1
    } else {
        q.out0 - HEADROOM as u64
    };
    let max_cost = if ls == LimitSet::TightMaxCost {
        q.cost0 - 1
    } else {
        q.cost0 + HEADROOM
    };
    (min_out, max_cost, cap)
}

/// Review-time facts the params need (measured on the base world; independent of lots/conditions).
#[derive(Clone, Copy, Debug)]
pub struct Review {
    pub slot: u64,
    pub spot_before_post_fee: u64,
    pub perp_lots: i64,
    pub quote_before: u64,
    pub equity: i64,
    pub asset_id: u32,
    pub gti_count: u8,
    pub atb_count: u8,
}

pub fn build_params(r: &Review, q: &QuoteL, ls: LimitSet) -> Params {
    let (min_out, max_cost, cap) = limits(q, ls);
    Params {
        version: PARAMS_VERSION,
        op: OP_UNWIND,
        spot_mode: SPOT_NATIVE_SOL,
        spot_decimals: SOL_DECIMALS,
        asset_id: r.asset_id,
        gti_count: r.gti_count,
        atb_count: r.atb_count,
        max_basis_bps: 0,
        nonce: 1,
        valid_until_slot: if ls == LimitSet::Expired {
            r.slot - 1
        } else {
            r.slot + VALID_FOR_SLOTS
        },
        expected_spot_before: r.spot_before_post_fee
            + if ls == LimitSet::StaleSpot {
                1_000_000
            } else {
                0
            },
        expected_perp_before: r.perp_lots,
        expected_quote_before: r.quote_before,
        spot_sell_atoms: q.lots * ATOMS_PER_LOT,
        perp_reduce_lots: q.lots,
        quote_min_out_atoms: min_out,
        perp_price_limit_ticks: cap,
        spot_mint: wsol_mint().to_bytes(),
        quote_mint: usdc_mint().to_bytes(),
        equity_before_max_atoms: r.equity,
        equity_after_min_atoms: r.equity - max_cost,
    }
}

pub fn review_of(w: &mut World) -> Review {
    let slot = w.ctx.svm.get_sysvar::<solana_clock::Clock>().slot;
    let eq = w.equity();
    let s0 = w.spot_lamports();
    Review {
        slot,
        spot_before_post_fee: s0 - FEE_LAMPORTS_ONE_SIG,
        perp_lots: eq.base_lots,
        quote_before: w.token_amount_or_zero(&w.user_usdc_ata()),
        equity: eq.total,
        asset_id: w.sol_asset_id,
        gti_count: w.keys.gti.len() as u8,
        atb_count: w.keys.atb.len() as u8,
    }
}

// ---------------------------------------------------------------------------------------------
// JSON helpers
// ---------------------------------------------------------------------------------------------

pub fn acc_json(k: &Pubkey, a: &Account) -> Value {
    json!({
        "address": k.to_string(), "owner": a.owner.to_string(), "lamports": a.lamports.to_string(),
        "executable": a.executable, "rentEpoch": a.rent_epoch.to_string(), "dataBase64": b64(&a.data),
    })
}
fn acc_from_json(v: &Value) -> (Pubkey, Account) {
    (
        pks(&v["address"]),
        Account {
            lamports: u64s(&v["lamports"]),
            data: unb64(v["dataBase64"].as_str().unwrap()),
            owner: pks(&v["owner"]),
            executable: v["executable"].as_bool().unwrap(),
            rent_epoch: u64s(&v["rentEpoch"]),
        },
    )
}
fn meta_json(m: &AccountMeta) -> Value {
    json!({"pubkey": m.pubkey.to_string(), "isSigner": m.is_signer, "isWritable": m.is_writable})
}
pub fn ix_json(ix: &Instruction) -> Value {
    json!({"programId": ix.program_id.to_string(), "accounts": ix.accounts.iter().map(meta_json).collect::<Vec<_>>(), "dataBase64": b64(&ix.data)})
}
fn ix_from_json(v: &Value) -> Instruction {
    Instruction {
        program_id: pks(&v["programId"]),
        accounts: v["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| AccountMeta {
                pubkey: pks(&m["pubkey"]),
                is_signer: m["isSigner"].as_bool().unwrap(),
                is_writable: m["isWritable"].as_bool().unwrap(),
            })
            .collect(),
        data: unb64(v["dataBase64"].as_str().unwrap()),
    }
}
fn clock_json(c: &solana_clock::Clock) -> Value {
    json!({"slot": c.slot, "epochStartTimestamp": c.epoch_start_timestamp, "epoch": c.epoch, "leaderScheduleEpoch": c.leader_schedule_epoch, "unixTimestamp": c.unix_timestamp})
}
fn clock_from_json(v: &Value) -> solana_clock::Clock {
    solana_clock::Clock {
        slot: v["slot"].as_u64().unwrap(),
        epoch_start_timestamp: v["epochStartTimestamp"].as_i64().unwrap(),
        epoch: v["epoch"].as_u64().unwrap(),
        leader_schedule_epoch: v["leaderScheduleEpoch"].as_u64().unwrap(),
        unix_timestamp: v["unixTimestamp"].as_i64().unwrap(),
    }
}

/// All user-state accounts of the SVM (programs, programdata and sysvars excluded), by address.
pub fn state_accounts(svm: &LiteSVM) -> BTreeMap<String, Account> {
    let airdrop = svm.airdrop_pubkey();
    let mut out = BTreeMap::new();
    for k in svm.accounts_db().inner.keys() {
        let Some(a) = svm.get_account(k) else {
            continue;
        };
        let is_programdata =
            a.owner == pk(LOADER_V3) && a.data.len() >= 4 && a.data[0..4] == [3, 0, 0, 0];
        if a.executable || is_programdata || a.owner == pk(SYSVAR_OWNER) || *k == airdrop {
            continue;
        }
        out.insert(k.to_string(), a);
    }
    out
}

pub fn receipt_json(r: &Receipt) -> Value {
    json!({
        "version": r.version, "status": r.status, "spotMode": r.spot_mode, "assetId": r.asset_id, "nonce": r.nonce, "slot": r.slot,
        "spotBefore": r.spot_before, "spotAfter": r.spot_after, "perpBeforeLots": r.perp_before_lots, "perpAfterLots": r.perp_after_lots,
        "quoteBefore": r.quote_before, "quoteAfter": r.quote_after, "spotSoldAtoms": r.spot_sold_atoms, "perpReducedLots": r.perp_reduced_lots,
        "atomsPerLot": r.atoms_per_lot, "exposureBefore": r.exposure_before.to_string(), "exposureAfter": r.exposure_after.to_string(),
        "equityAfter": r.equity_after, "collateralAfter": r.collateral_after, "quoteBasisAfter": r.quote_basis_after, "fundingAfter": r.funding_after,
        "equityBeforeMax": r.equity_before_max, "equityAfterMin": r.equity_after_min, "quoteMinOut": r.quote_min_out,
    })
}
pub fn pre_json(p: &PreRecord) -> Value {
    json!({
        "version": p.version, "spotMode": p.spot_mode, "assetId": p.asset_id, "nonce": p.nonce, "slot": p.slot, "spot": p.spot,
        "perpLots": p.perp_lots, "walletQuote": p.wallet_quote, "collateral": p.collateral, "quoteBasis": p.quote_basis,
        "funding": p.funding, "equity": p.equity, "equityBeforeMax": p.equity_before_max,
    })
}
/// Normalised outcome of one guarded transaction.
pub fn outcome_json(s: &Sent) -> Value {
    json!({
        "ok": s.ok,
        "guardError": s.guard_error.map(|e| e.name()),
        "guardErrorCode": s.guard_error.map(|e| e.code()),
        "rawError": s.error,
        "failingIx": s.failing_ix,
        "computeUnits": s.compute_units,
        "feeLamports": s.fee_lamports,
        "txBytes": s.tx_bytes,
        "preRecord": s.pre_record().as_ref().map(pre_json),
        "receipt": s.receipt().as_ref().map(receipt_json),
    })
}

// ---------------------------------------------------------------------------------------------
// the guarded transaction (shared recipe)
// ---------------------------------------------------------------------------------------------

/// Instruction list of the guarded unwind, in order:
/// SetComputeUnitLimit(1_000_000), Pre, route setup (wrap), route swap, route cleanup, Phoenix order, Post.
pub fn guarded_ixs(
    metas: &[AccountMeta],
    params: &Params,
    setup: &[Instruction],
    swap: Instruction,
    cleanup: Option<Instruction>,
    order: Instruction,
) -> Vec<Instruction> {
    let mut pre = vec![IX_PRE];
    pre.extend_from_slice(&params.encode());
    let mut v = vec![sc::compute_budget(CU_LIMIT)];
    v.push(Instruction {
        program_id: guard_id(),
        accounts: metas.to_vec(),
        data: pre,
    });
    v.extend(setup.iter().cloned());
    v.push(swap);
    v.extend(cleanup);
    v.push(order);
    v.push(Instruction {
        program_id: guard_id(),
        accounts: metas.to_vec(),
        data: vec![IX_POST],
    });
    v
}

/// Patch of the route setup (System wrap transfer) and swap for `lots`.
pub fn patched_route(route: &Route, lots: u64) -> (Vec<Instruction>, Instruction) {
    let in_amount = in_amount_for(lots);
    let mut setup = route.setup.clone();
    patch_wrap(&mut setup, route.in_amount, in_amount);
    (setup, route.swap_with(in_amount, 0))
}
fn patch_wrap(setup: &mut [Instruction], base_in: u64, in_amount: u64) {
    if in_amount == base_in {
        return;
    }
    for ix in setup.iter_mut() {
        if ix.program_id == pk(ids::SYSTEM) && ix.data.len() == 12 && ix.data[0..4] == [2, 0, 0, 0]
        {
            let old = u64::from_le_bytes(ix.data[4..12].try_into().unwrap());
            ix.data[4..12].copy_from_slice(&(old + in_amount - base_in).to_le_bytes());
        }
    }
}

fn send_v0_raw(
    svm: &mut LiteSVM,
    key: &Keypair,
    ixs: &[Instruction],
    alts: &[AddressLookupTableAccount],
) -> Sent {
    use solana_message::{VersionedMessage, v0};
    use solana_transaction::versioned::VersionedTransaction;
    svm.expire_blockhash();
    let bh = svm.latest_blockhash();
    let msg = v0::Message::try_compile(&key.pubkey(), ixs, alts, bh).expect("compile");
    let tx = VersionedTransaction::try_new(VersionedMessage::V0(msg), &[key]).expect("sign");
    let size = bincode::serialize(&tx).expect("ser").len();
    match svm.send_transaction(tx) {
        Ok(m) => Sent::from_ok(&m, size),
        Err(f) => Sent::from_err(&f, size),
    }
}

// ---------------------------------------------------------------------------------------------
// export
// ---------------------------------------------------------------------------------------------

pub struct Exported {
    pub world: Value,
    pub review: Review,
    pub quotes: Vec<QuoteL>,
}

fn program_list(w: &World) -> Vec<Value> {
    let lock = read_lock().expect("programs.lock.json");
    let mut v = vec![];
    for (id, a) in w
        .ctx
        .svm
        .accounts_db()
        .inner
        .keys()
        .filter_map(|k| w.ctx.svm.get_account(k).map(|a| (*k, a)))
    {
        if !a.executable || a.owner != pk(LOADER_V3) {
            continue;
        }
        let (name, sha256, bytes, source) = if let Some(e) =
            lock.entries.iter().find(|e| e.program_id == id.to_string())
        {
            (e.name.clone(), e.sha256.clone(), e.bytes as u64, "fixtures/programs.lock.json (mainnet-readonly-data, fetched by harness/src/bin/fetch_programs.rs)".to_string())
        } else if id == guard_id() {
            let elf = std::fs::read(guard_so()).unwrap();
            ("heddle_guard".to_string(), sha(&elf), elf.len() as u64, "programs/heddle-guard/target/deploy/heddle_guard.so (Heddle guard v3, built locally)".to_string())
        } else {
            continue;
        };
        v.push(json!({"name": name, "programId": id.to_string(), "loader": LOADER_V3, "sha256": sha256, "bytes": bytes, "source": source}));
    }
    v.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    v
}

pub fn export_world(route: &Route) -> Exported {
    let mut w = sc::build_world(route, &Setup::default());
    let clock = w.ctx.svm.get_sysvar::<solana_clock::Clock>();
    let accounts: Vec<Value> = state_accounts(&w.ctx.svm)
        .iter()
        .map(|(k, a)| acc_json(&pk(k), a))
        .collect();
    let programs = program_list(&w);

    // quotes (fresh worlds), review (this world)
    let quotes: Vec<QuoteL> = LOTS.iter().map(|l| measure_quote_lots(route, *l)).collect();
    let review = review_of(&mut w);

    // order instruction templates + field offsets
    let cap = quotes[1].last_tick + HEADROOM as u64 / (TICK_ATOMS_PER_LOT * 400);
    let sentinel_lots = 0x0123_4567u64;
    let probe = sc::order_ix(&w, sentinel_lots, cap, 0, true);
    let lots_hits: Vec<usize> = probe
        .data
        .windows(8)
        .enumerate()
        .filter(|(_, x)| *x == sentinel_lots.to_le_bytes())
        .map(|(i, _)| i)
        .collect();
    assert_eq!(
        lots_hits.len(),
        1,
        "order lots offset must be unique: {lots_hits:?}"
    );
    let lots_off = lots_hits[0];
    assert_eq!(order_price_ticks(&probe), cap);
    let mut orders = serde_json::Map::new();
    for q in &quotes {
        let (_, _, cap) = limits(q, LimitSet::Generous);
        let o = sc::order_ix(&w, q.lots, cap, 0, true);
        // prove the patch recipe: template(400, cap) with lots/price patched == builder output
        let mut patched = sc::order_ix(&w, 400, cap, 0, true);
        patched.data[lots_off..lots_off + 8].copy_from_slice(&q.lots.to_le_bytes());
        assert_eq!(patched.data, o.data, "order patch recipe");
        orders.insert(q.lots.to_string(), ix_json(&o));
    }

    // heddle ALT recipe: identical key list for every quantity
    let metas = w.guard_metas();
    let mut alt_keys: Option<Vec<Pubkey>> = None;
    for q in &quotes {
        let (setup, swap) = patched_route(route, q.lots);
        let (_, _, cap) = limits(q, LimitSet::Generous);
        let params = build_params(&review, q, LimitSet::Generous);
        let ixs = guarded_ixs(
            &metas,
            &params,
            &setup,
            swap,
            route.cleanup.clone(),
            sc::order_ix(&w, q.lots, cap, 0, true),
        );
        let alt = w.install_heddle_alt(&ixs);
        match &alt_keys {
            None => alt_keys = Some(alt.addresses.clone()),
            Some(k) => assert_eq!(
                k, &alt.addresses,
                "heddle ALT key list is quantity-independent"
            ),
        }
    }
    let alt_keys = alt_keys.unwrap();
    let alt_key = Pubkey::find_program_address(&[b"heddle-alt"], &guard_id()).0;
    let alt_lamports = w
        .ctx
        .svm
        .minimum_balance_for_rent_exemption(56 + 32 * alt_keys.len());

    // route
    let o = route.in_amount_offset();
    assert_eq!(o, 8, "route layout: in_amount at data[8..16]");
    let wrap_idx: Vec<usize> = route
        .setup
        .iter()
        .enumerate()
        .filter(|(_, ix)| {
            ix.program_id == pk(ids::SYSTEM) && ix.data.len() == 12 && ix.data[0..4] == [2, 0, 0, 0]
        })
        .map(|(i, _)| i)
        .collect();
    assert_eq!(
        wrap_idx.len(),
        1,
        "exactly one System wrap transfer in route setup"
    );

    let user = w.user_pk();
    let world = json!({
        "format": "heddle-sandbox-world/1",
        "provenance": "litesvm-local world built by harness scenarios::build_world(route, Setup::default()); protocol binaries are the real mainnet programs (hashes below); account state of the Jupiter route is a read-only mainnet snapshot (mainnet-readonly-data). Nothing here was sent to any network.",
        "generatedBy": "cargo run --release --bin export_sandbox (harness/)",
        "signer": {
            "note": "PUBLIC TEST KEY. Deterministic key derived by the Phoenix localnet test crate (seed 'rise-configurable-localnet-v1' / 'actor:alice'). It controls nothing of value; never reuse it.",
            "address": user.to_string(),
            "secretKey64Base64": b64(&w.user_key.to_bytes()),
        },
        "programs": programs,
        "clock": clock_json(&clock),
        "addresses": {
            "user": user.to_string(), "trader": w.trader_pk().to_string(),
            "wsolAta": w.user_wsol_ata().to_string(), "usdcAta": w.user_usdc_ata().to_string(),
            "wsolMint": wsol_mint().to_string(), "usdcMint": usdc_mint().to_string(), "collateralMint": w.collateral_mint().to_string(),
            "guard": guard_id().to_string(), "phoenix": w.keys.phoenix.to_string(), "hawkeye": w.keys.hawkeye.to_string(),
            "globalConfig": w.keys.global_config.to_string(), "perpAssetMap": w.keys.perp_asset_map.to_string(),
            "globalTraderIndex": w.keys.gti.iter().map(|k| k.to_string()).collect::<Vec<_>>(),
            "activeTraderBuffer": w.keys.atb.iter().map(|k| k.to_string()).collect::<Vec<_>>(),
            "orderbook": w.keys.orderbook.to_string(), "spline": w.keys.spline.to_string(),
            "emberState": w.ember_state().to_string(), "instructionsSysvar": ix_sysvar().to_string(),
            "whirlpool": route.pool_key().to_string(),
        },
        "market": {"symbol": "SOL", "assetId": w.sol_asset_id, "markUsd": sc::MARK, "markTicks": sc::MARK_TICKS, "atomsPerLot": ATOMS_PER_LOT, "tickAtomsPerLot": TICK_ATOMS_PER_LOT, "baseLotDecimals": SOL_BASE_LOT_DECIMALS},
        "review": {
            "slot": review.slot, "spotBeforePostFee": review.spot_before_post_fee, "perpLots": review.perp_lots, "quoteBefore": review.quote_before,
            "equity": review.equity, "assetId": review.asset_id, "gtiCount": review.gti_count, "atbCount": review.atb_count,
            "walletLamports": w.lamports(&user), "feeLamportsOneSig": FEE_LAMPORTS_ONE_SIG,
        },
        "quotes": quotes.iter().map(|q| {
            let (min_out, max_cost, cap) = limits(q, LimitSet::Generous);
            json!({"lots": q.lots, "inAmountAtoms": in_amount_for(q.lots), "out0": q.out0, "cost0": q.cost0, "lastTick": q.last_tick,
                   "generous": {"minOut": min_out, "maxCost": max_cost, "capTicks": cap}})
        }).collect::<Vec<_>>(),
        "limitRules": {
            "headroomAtoms": HEADROOM, "validForSlots": VALID_FOR_SLOTS,
            "capTicks": "lastTick + floor(headroomAtoms / (tickAtomsPerLot * lots))",
            "generous": "minOut = out0 - headroom; maxCost = cost0 + headroom",
            "tight_min_out": "minOut = out0 + 1 (others generous)",
            "tight_max_cost": "maxCost = cost0 - 1 (others generous)",
            "expired": "valid_until_slot = review.slot - 1 (others generous)",
            "stale_spot": "expected_spot_before = review.spotBeforePostFee + 1_000_000 (others generous)",
            "params": "valid_until_slot = review.slot + validForSlots; equity_before_max = review.equity; equity_after_min = review.equity - maxCost; nonce = 1; spot_sell_atoms = lots * atomsPerLot; perp_reduce_lots = lots; max_basis_bps = 0",
        },
        "guardAccountMetas": w.guard_metas().iter().map(meta_json).collect::<Vec<_>>(),
        "route": {
            "baseInAmountAtoms": route.in_amount.to_string(), "baseLots": route.in_amount / ATOMS_PER_LOT,
            "computeBudget": [{"programId": ids::COMPUTE_BUDGET, "note": "SetComputeUnitLimit(1_000_000): data = 0x02 || u32 LE", "dataBase64": b64(&sc::compute_budget(CU_LIMIT).data)}],
            "setup": route.setup.iter().map(ix_json).collect::<Vec<_>>(),
            "swap": ix_json(&route.swap),
            "cleanup": route.cleanup.as_ref().map(ix_json),
            "patch": {
                "swapData": {"inAmountU64LE": [8, 16], "quotedOutU64LE": [16, 24], "slippageBpsU16LE": [24, 26], "platformFeeU8": 26,
                              "guardedLane": "in_amount = lots * atomsPerLot; quotedOut = 0; slippageBps = 0; platformFee byte untouched"},
                "setupWrap": {"setupIndex": wrap_idx[0], "note": "System Transfer (data = 02 00 00 00 || u64 LE lamports at [4,12]); new = old + inAmount - baseInAmountAtoms"},
            },
            "alts": route.alts.iter().map(|a| json!({"key": a.key.to_string(), "addresses": a.addresses.iter().map(|x| x.to_string()).collect::<Vec<_>>(),
                "note": "account contents are in accounts[] (last_extended_slot normalised to 0)"})).collect::<Vec<_>>(),
            "labels": route.route_labels,
            "snapshotSlot": route.snapshot_slot, "snapshotTime": route.snapshot_time,
        },
        "phoenixOrder": {
            "note": "Phoenix reduce-only IOC market BUY (SDK-built), min_base_lots_to_fill = 0 in the guarded lane. Template per quantity built with cap = generous capTicks.",
            "templates": orders,
            "patch": {"lotsU64LE": [lots_off, lots_off + 8], "priceTicksU64LE": [11, 19], "priceOptionTagU8": 10, "note": "template(400) with lots and price patched equals the builder output for any lots/price"},
        },
        "heddleAlt": {
            "note": "Per-transaction lookup table: PDA(['heddle-alt'], guard). Written as an account before each transaction. Address list is identical for every quantity.",
            "key": alt_key.to_string(), "lamports": alt_lamports.to_string(), "addresses": alt_keys.iter().map(|x| x.to_string()).collect::<Vec<_>>(),
            "accountLayout": "56-byte header (u32 LE 1; u64 LE deactivation_slot = u64::MAX; u64 last_extended_slot = 0; u8 start index = 0; Option<authority> = None (0); 2 bytes padding) then 32 bytes per address",
            "owner": ALT_PROGRAM,
        },
        "transaction": {
            "version": "v0", "feePayerAndSigner": user.to_string(),
            "order": ["SetComputeUnitLimit(1_000_000)", "Heddle Pre (data = 0x00 || Params(164 B))", "route.setup[*] (patched)", "route.swap (patched)", "route.cleanup", "Phoenix order (patched)", "Heddle Post (data = 0x01)"],
            "lookupTables": ["route.alts[*]", "heddleAlt"],
            "blockhash": "expire the SVM blockhash before every transaction (fresh hash)",
        },
        "accounts": accounts,
    });
    Exported {
        world,
        review,
        quotes,
    }
}

// ---------------------------------------------------------------------------------------------
// conditions (account diffs)
// ---------------------------------------------------------------------------------------------

pub fn export_condition(
    route: &Route,
    base: &BTreeMap<String, Account>,
    base_clock: &solana_clock::Clock,
    c: &Condition,
) -> Value {
    let mut w = sc::build_world(route, &Setup::default());
    for e in &c.events {
        sc::apply_event(&mut w, route, e);
    }
    let now = state_accounts(&w.ctx.svm);
    let clock = w.ctx.svm.get_sysvar::<solana_clock::Clock>();
    let changed: Vec<Value> = now
        .iter()
        .filter(|(k, a)| base.get(*k) != Some(a))
        .map(|(k, a)| acc_json(&pk(k), a))
        .collect();
    let removed: Vec<&String> = base.keys().filter(|k| !now.contains_key(*k)).collect();
    let clock_changed = clock != *base_clock;
    json!({
        "format": "heddle-sandbox-condition/1",
        "id": c.id, "title": c.title, "plain": c.plain, "params": c.params,
        "events": c.events.iter().map(|e| e.describe()).collect::<Vec<_>>(),
        "clock": if clock_changed { clock_json(&clock) } else { Value::Null },
        "removed": removed,
        "accounts": changed,
    })
}

// ---------------------------------------------------------------------------------------------
// golden (measured by the harness with the real SdkLocalnetContext)
// ---------------------------------------------------------------------------------------------

pub fn golden_case(
    route: &Route,
    review_expected: &Review,
    q: &QuoteL,
    c: &Condition,
    ls: LimitSet,
) -> Value {
    let mut w = sc::build_world(route, &Setup::default());
    let rv = Snap::take(&mut w);
    let rv_lamports = w.lamports(&w.user_pk());
    let review = review_of(&mut w);
    assert_eq!(review.slot, review_expected.slot);
    assert_eq!(review.equity, review_expected.equity);
    let params = build_params(&review, q, ls);
    // cross-check against the harness's own authorisation builder
    let (min_out, max_cost, cap) = limits(q, ls);
    let mut own = w.unwind_params(q.lots, min_out, VALID_FOR_SLOTS, cap, max_cost);
    if ls == LimitSet::Expired {
        own.valid_until_slot = review.slot - 1;
    }
    if ls == LimitSet::StaleSpot {
        own.expected_spot_before += 1_000_000;
    }
    assert_eq!(own, params, "build_params == World::unwind_params");
    for e in &c.events {
        sc::apply_event(&mut w, route, e);
    }
    let user = w.user_pk();
    let b = Snap::take(&mut w);
    let b_lamports = w.lamports(&user);
    let (setup, swap) = patched_route(route, q.lots);
    let order = sc::order_ix(&w, q.lots, cap, 0, true);
    let ixs = guarded_ixs(
        &w.guard_metas(),
        &params,
        &setup,
        swap,
        route.cleanup.clone(),
        order,
    );
    let mut alts = route.alts.clone();
    alts.push(w.install_heddle_alt(&ixs));
    let sent = w.send_v0(&ixs, &alts);
    let a = Snap::take(&mut w);
    let a_lamports = w.lamports(&user);
    let mut pre = vec![IX_PRE];
    pre.extend_from_slice(&params.encode());
    json!({
        "id": format!("{}-{}-{}", q.lots, c.id, LIMIT_SETS.iter().find(|(l, _)| *l == ls).unwrap().1),
        "lots": q.lots, "condition": c.id, "limitSet": LIMIT_SETS.iter().find(|(l, _)| *l == ls).unwrap().1,
        "limits": {"minOut": min_out, "maxCost": max_cost, "capTicks": cap},
        "preDataBase64": b64(&pre),
        "reviewed": {"walletLamports": rv_lamports, "usdcAtoms": rv.wallet, "perpLots": rv.perp, "equityA": rv.eq.total},
        "before": {"walletLamports": b_lamports, "usdcAtoms": b.wallet, "perpLots": b.perp, "equityA": b.eq.total},
        "after": {"walletLamports": a_lamports, "usdcAtoms": a.wallet, "perpLots": a.perp, "equityA": a.eq.total},
        "outcome": outcome_json(&sent),
    })
}
// ---------------------------------------------------------------------------------------------
// replay engine: ONLY exported files + cached binaries
// ---------------------------------------------------------------------------------------------

pub struct Replay {
    pub svm: LiteSVM,
    pub key: Keypair,
    pub world: Value,
}

impl Replay {
    pub fn load(world: &Value, cond: &Value) -> Replay {
        let mut svm = LiteSVM::new();
        svm.warp_to_slot(0);
        for p in world["programs"].as_array().unwrap() {
            let name = p["name"].as_str().unwrap();
            let path = if name == "heddle_guard" {
                guard_so()
            } else {
                require_so(name)
            };
            let elf = std::fs::read(&path).expect("program elf");
            assert_eq!(
                sha(&elf),
                p["sha256"].as_str().unwrap(),
                "program hash {name}"
            );
            svm.add_program(pks(&p["programId"]), &elf)
                .expect("add program");
        }
        for a in world["accounts"].as_array().unwrap() {
            let (k, acc) = acc_from_json(a);
            svm.set_account(k, acc).expect("set account");
        }
        let mut clock = clock_from_json(&world["clock"]);
        if let Some(c) = cond.get("accounts") {
            for a in c.as_array().unwrap() {
                let (k, acc) = acc_from_json(a);
                svm.set_account(k, acc).expect("set condition account");
            }
            assert!(
                cond["removed"].as_array().unwrap().is_empty(),
                "conditions never remove accounts"
            );
            if !cond["clock"].is_null() {
                clock = clock_from_json(&cond["clock"]);
            }
        }
        svm.set_sysvar(&clock);
        let key =
            Keypair::try_from(&unb64(world["signer"]["secretKey64Base64"].as_str().unwrap())[..])
                .expect("signer");
        Replay {
            svm,
            key,
            world: world.clone(),
        }
    }

    fn lamports(&self, a: &Pubkey) -> u64 {
        self.svm.get_account(a).map(|x| x.lamports).unwrap_or(0)
    }
    fn usdc(&self) -> u64 {
        let ata = pks(&self.world["addresses"]["usdcAta"]);
        match self.svm.get_account(&ata) {
            Some(a) if a.data.len() >= 72 => u64::from_le_bytes(a.data[64..72].try_into().unwrap()),
            _ => 0,
        }
    }

    /// Params for (lots, limit set) from world.json alone.
    pub fn params(world: &Value, lots: u64, ls: LimitSet) -> Params {
        let r = &world["review"];
        let review = Review {
            slot: r["slot"].as_u64().unwrap(),
            spot_before_post_fee: r["spotBeforePostFee"].as_u64().unwrap(),
            perp_lots: r["perpLots"].as_i64().unwrap(),
            quote_before: r["quoteBefore"].as_u64().unwrap(),
            equity: r["equity"].as_i64().unwrap(),
            asset_id: r["assetId"].as_u64().unwrap() as u32,
            gti_count: r["gtiCount"].as_u64().unwrap() as u8,
            atb_count: r["atbCount"].as_u64().unwrap() as u8,
        };
        let qj = world["quotes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|q| q["lots"].as_u64() == Some(lots))
            .expect("quote for lots");
        let q = QuoteL {
            lots,
            out0: qj["out0"].as_u64().unwrap(),
            cost0: qj["cost0"].as_i64().unwrap(),
            last_tick: qj["lastTick"].as_u64().unwrap(),
        };
        build_params(&review, &q, ls)
    }

    /// Run the guarded unwind exactly as the TypeScript executor must; returns (golden-shaped) JSON.
    pub fn run(&mut self, lots: u64, ls: LimitSet) -> (Params, Value) {
        let w = self.world.clone();
        let params = Self::params(&w, lots, ls);
        let route = &w["route"];
        let patch_in = in_amount_for(lots);
        let base_in = u64s(&route["baseInAmountAtoms"]);
        let mut setup: Vec<Instruction> = route["setup"]
            .as_array()
            .unwrap()
            .iter()
            .map(ix_from_json)
            .collect();
        patch_wrap(&mut setup, base_in, patch_in);
        let mut swap = ix_from_json(&route["swap"]);
        swap.data[8..16].copy_from_slice(&patch_in.to_le_bytes());
        swap.data[16..24].copy_from_slice(&0u64.to_le_bytes());
        swap.data[24..26].copy_from_slice(&0u16.to_le_bytes());
        let cleanup = route["cleanup"]
            .as_object()
            .map(|_| ix_from_json(&route["cleanup"]));
        let mut order = ix_from_json(&w["phoenixOrder"]["templates"]["400"]);
        let lo = w["phoenixOrder"]["patch"]["lotsU64LE"][0].as_u64().unwrap() as usize;
        order.data[lo..lo + 8].copy_from_slice(&lots.to_le_bytes());
        order.data[11..19].copy_from_slice(&params.perp_price_limit_ticks.to_le_bytes());
        let metas: Vec<AccountMeta> = w["guardAccountMetas"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| AccountMeta {
                pubkey: pks(&m["pubkey"]),
                is_signer: m["isSigner"].as_bool().unwrap(),
                is_writable: m["isWritable"].as_bool().unwrap(),
            })
            .collect();
        let ixs = guarded_ixs(&metas, &params, &setup, swap, cleanup, order);

        let mut alts: Vec<AddressLookupTableAccount> = route["alts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| AddressLookupTableAccount {
                key: pks(&a["key"]),
                addresses: a["addresses"].as_array().unwrap().iter().map(pks).collect(),
            })
            .collect();
        let ha = &w["heddleAlt"];
        let addrs: Vec<Pubkey> = ha["addresses"]
            .as_array()
            .unwrap()
            .iter()
            .map(pks)
            .collect();
        let hkey = pks(&ha["key"]);
        self.svm
            .set_account(hkey, alt_account(&addrs, u64s(&ha["lamports"])))
            .expect("alt");
        alts.push(AddressLookupTableAccount {
            key: hkey,
            addresses: addrs,
        });

        let user = pks(&w["addresses"]["user"]);
        let (bl, bu) = (self.lamports(&user), self.usdc());
        let key = Keypair::try_from(&self.key.to_bytes()[..]).unwrap();
        let sent = send_v0_raw(&mut self.svm, &key, &ixs, &alts);
        let (al, au) = (self.lamports(&user), self.usdc());
        let mut pre = vec![IX_PRE];
        pre.extend_from_slice(&params.encode());
        (
            params,
            json!({
                "preDataBase64": b64(&pre),
                "before": {"walletLamports": bl, "usdcAtoms": bu},
                "after": {"walletLamports": al, "usdcAtoms": au},
                "outcome": outcome_json(&sent),
            }),
        )
    }
}

/// The fields a replay can reproduce; compared with the golden case.
pub fn core_view(v: &Value) -> Value {
    json!({
        "preDataBase64": v["preDataBase64"],
        "before": {"walletLamports": v["before"]["walletLamports"], "usdcAtoms": v["before"]["usdcAtoms"]},
        "after": {"walletLamports": v["after"]["walletLamports"], "usdcAtoms": v["after"]["usdcAtoms"]},
        "outcome": v["outcome"],
    })
}
