//! The comparative scenario suite: the same authorised unwind, three ways, on the same market.
//!
//! * **Lane A** — two separate transactions (swap, then reduce-only perp order). Venue-native per-leg limits.
//! * **Lane B** — ONE atomic transaction: exact-quantity swap + reduce-only IOC order with the full
//!   size as its minimum fill, and quote-aware per-leg limits derived from the user's headroom. This is
//!   the strongest thing a careful integrator can build *without* a portfolio-level guard.
//! * **Lane C** — Heddle: the same legs inside a `Pre`/`Post` pair that enforces the five conditions
//!   the user approved (exact position changes, remaining exposure, minimum USDC received, worst perp
//!   price, maximum combined cost) from authoritative on-chain state.
//!
//! Everything is *measured*: each lane runs in a fresh deterministic world, the portfolio is read
//! before and after, and the verdict is computed from the numbers by [`judge`]. An unguarded,
//! honest execution on the market as it stands at landing (the "oracle") decides whether a valid
//! execution existed, so a rejection can be called right or wrong. Nothing here is mocked: Jupiter v6,
//! Orca Whirlpool, Phoenix Eternal/Ember/Hawkeye run as their deployed mainnet binaries.
//!
//! Sandbox perturbations (a pool price shift, a thinner book, an extra position) are explicit
//! [`Event`]s applied *after* the review snapshot and *before* landing, exactly like market movement.
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use heddle_ix::{GuardError, Params};
use phoenix_rise_ix::types::Side;
use phoenix_rise_litesvm_test::{
    FixtureOraclePriceUpdate, FixturePrice, OrderOptions, OrderSize, SplineLiquidity,
};
use sha2::{Digest, Sha256};
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;

use crate::evidence as ev;
use crate::jupiter::Route;
use crate::world::*;

pub const MARK: f64 = 59.58;
pub const MARK_TICKS: u64 = 5958;
pub const COLLATERAL: u64 = 10_000_000_000;
pub const WALLET_LAMPORTS: u64 = 10_000_000_000;
/// The user's allowance above the quoted cost for market movement: 0.25 USDC on a ~238 USDC unwind.
pub const HEADROOM: i64 = 250_000;
/// One Phoenix price tick is 100 quote atoms per base lot (USD 0.01 per SOL).
pub const TICK_ATOMS_PER_LOT: u64 = 100;
pub const CU_LIMIT: u32 = 1_000_000;
const DEFAULT_VALID_SLOTS: u64 = 50;

// ------------------------------------------------------------------------------------------------
// Scenario description
// ------------------------------------------------------------------------------------------------

/// The portfolio at review time.
#[derive(Clone, Debug)]
pub struct Setup {
    pub short_lots: u64,
    /// Price at which the short was opened; the book is re-centred to [`MARK`] afterwards.
    pub open_mark: f64,
    /// Funding that accrued before the review: perp index (USD) vs the mark, three hours.
    pub funding_index: Option<f64>,
}

impl Default for Setup {
    fn default() -> Self {
        Setup {
            short_lots: 750,
            open_mark: MARK,
            funding_index: None,
        }
    }
}

/// Something that happens between the review and the landing.
#[derive(Clone, Debug)]
pub enum Event {
    /// Phoenix book (and oracle mark) moves by `k` ticks (USD 0.01/SOL each).
    BookTicks(i32),
    /// Spot pool price moves by `bps` (positive = SOL worth more USDC).
    PoolBps(i32),
    /// Phoenix spline liquidity thins to this many lots per tick.
    ThinBook(u32),
    /// The user's perp short grows by this many lots (another order landed first).
    ExtraShort(u64),
    /// The wallet's SOL balance changes by this many lamports.
    WalletLamports(i64),
    /// Funding keeps accruing: index (USD) vs mark for this many hours.
    FundingDrift { index_usd: f64, hours: u32 },
}

impl Event {
    pub fn describe(&self) -> String {
        match self {
            Event::BookTicks(k) => format!(
                "Phoenix book moves {:+} ticks (${:+.2}/SOL) after the quote",
                k,
                f64::from(*k) / 100.0
            ),
            Event::PoolBps(b) => format!("spot pool price moves {b:+} bps after the quote"),
            Event::ThinBook(n) => format!("Phoenix ask liquidity thins to {n} lots per price tick"),
            Event::ExtraShort(l) => {
                format!("another order lands first and adds {l} lots to the short")
            }
            Event::WalletLamports(d) => format!(
                "wallet SOL balance changes by {:+.3} SOL after review",
                *d as f64 / 1e9
            ),
            Event::FundingDrift { index_usd, hours } => {
                format!(
                    "{hours} h of funding accrues after review (index ${index_usd:.2} vs mark ${MARK:.2})"
                )
            }
        }
    }
}

/// How the submitted transaction deviates from the honest one (builder bug or attacker).
#[derive(Clone, Debug, PartialEq)]
pub enum Tamper {
    None,
    /// The builder forgot the venue-native slippage limits.
    NoNativeBounds,
    /// The Jupiter route sells twice the authorised amount.
    SwapDoubleAmount,
    /// The Phoenix order reduces this many lots more than authorised.
    OrderExtraLots(u64),
    /// A token transfer sends the swap proceeds to the attacker.
    StealProceeds,
    /// A system transfer sends SOL to the attacker.
    DrainSol(u64),
    // --- guard-only bypass attempts (lane C only) ---
    DropPost,
    TrailingInstruction,
    DuplicatePre,
    PostOtherAccounts,
    SecondSwap,
    LimitOrder,
    NotReduceOnly,
    PriceAboveBound,
    Expired,
    CeilingBelowEquity,
    LotMismatch,
    HugePriorityFee,
    ForgedDecimals,
    SwapSellsOtherAmount,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CostLimit {
    /// `max cost = quoted cost + headroom`
    QuotePlus(i64),
    /// `max cost = cost of the honest execution at landing + offset` (boundary tests)
    Actual(i64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BKind {
    /// Each leg may use half the headroom (safe against the combined limit, but rigid).
    Split,
    /// Each leg may use all of the headroom (never rejects a valid trade, but can exceed the limit).
    Wide,
}

#[derive(Clone, Debug, Default)]
pub struct Expect {
    pub a: Option<ev::Verdict>,
    pub b: Option<ev::Verdict>,
    pub c: Option<ev::Verdict>,
    pub b_wide: Option<ev::Verdict>,
    /// Exact guard error expected on lane C (when it rejects).
    pub c_error: Option<GuardError>,
    /// Whether a valid execution is expected to exist (measured; asserted by the tests).
    pub valid: Option<bool>,
}

#[derive(Clone, Debug)]
pub struct Spec {
    pub id: &'static str,
    pub group: &'static str,
    pub title: &'static str,
    pub plain: &'static str,
    pub technical: &'static str,
    pub note: Option<&'static str>,
    pub setup: Setup,
    pub events: Vec<Event>,
    pub lots: u64,
    pub max_cost: CostLimit,
    pub tamper: Tamper,
    pub b_variants: Vec<BKind>,
    pub guard_only: bool,
    pub valid_for_slots: u64,
    pub expect: Expect,
}

impl Spec {
    fn new(
        id: &'static str,
        group: &'static str,
        title: &'static str,
        plain: &'static str,
        technical: &'static str,
    ) -> Spec {
        Spec {
            id,
            group,
            title,
            plain,
            technical,
            note: None,
            setup: Setup::default(),
            events: vec![],
            lots: 400,
            max_cost: CostLimit::QuotePlus(HEADROOM),
            tamper: Tamper::None,
            b_variants: vec![BKind::Wide],
            guard_only: false,
            valid_for_slots: DEFAULT_VALID_SLOTS,
            expect: Expect::default(),
        }
    }
    fn setup(mut self, s: Setup) -> Self {
        self.setup = s;
        self
    }
    fn events(mut self, e: Vec<Event>) -> Self {
        self.events = e;
        self
    }
    fn cost(mut self, c: CostLimit) -> Self {
        self.max_cost = c;
        self
    }
    fn tamper(mut self, t: Tamper) -> Self {
        self.tamper = t;
        self
    }
    fn guard_only(mut self) -> Self {
        self.guard_only = true;
        self.b_variants = vec![];
        self
    }
    fn slots(mut self, n: u64) -> Self {
        self.valid_for_slots = n;
        self
    }
    fn note(mut self, n: &'static str) -> Self {
        self.note = Some(n);
        self
    }
    fn expect(mut self, e: Expect) -> Self {
        self.expect = e;
        self
    }
}

// ------------------------------------------------------------------------------------------------
// World construction and measurement
// ------------------------------------------------------------------------------------------------

pub fn build_world(route: &Route, setup: &Setup) -> World {
    let mut w = World::new(setup.open_mark, COLLATERAL);
    w.open_short(setup.short_lots);
    if (setup.open_mark - MARK).abs() > 1e-9 {
        w.ctx
            .set_mark_price("SOL", MARK)
            .expect("re-centre the book");
        w.mark_usd = MARK;
    }
    route.install(&mut w);
    w.ctx
        .refresh_all_prices()
        .expect("refresh oracle prices after clock move");
    assert_eq!(
        route.taker,
        w.user_pk(),
        "fixture taker == deterministic user"
    );
    w.set_wallet_lamports(WALLET_LAMPORTS);
    if let Some(index) = setup.funding_index {
        skew_funding(&mut w, index, 3);
    }
    w
}

fn usd(p: f64) -> FixturePrice {
    FixturePrice {
        value: (p * 1000.0).round() as u64,
        expo: 3,
    }
}

/// Let funding accrue: the perp mark stays, the index moves, time passes.
fn skew_funding(w: &mut World, index_usd: f64, hours: u32) {
    let mark = usd(w.mark_usd);
    for _ in 0..hours {
        w.ctx.update_oracle_prices(&[FixtureOraclePriceUpdate::new(
            "SOL",
            Some(mark),
            usd(index_usd),
        )]);
        w.ctx.advance_time(3600).expect("advance time");
    }
    w.ctx.update_oracle_prices(&[FixtureOraclePriceUpdate::new(
        "SOL",
        Some(mark),
        usd(index_usd),
    )]);
}

pub fn apply_event(w: &mut World, route: &Route, e: &Event) {
    match e {
        Event::BookTicks(k) => {
            w.mark_usd = ((w.mark_usd * 100.0).round() + f64::from(*k)) / 100.0;
            w.ctx
                .set_mark_price("SOL", w.mark_usd)
                .expect("move the book");
            w.ctx.refresh_all_prices().expect("refresh");
        }
        Event::PoolBps(b) => route.shift_pool_price_bps(w, *b),
        Event::ThinBook(n) => {
            w.ctx
                .set_spline_liquidity("SOL", SplineLiquidity::default().base_lots_per_tick(*n))
                .expect("thin the book");
            w.ctx.refresh_all_prices().expect("refresh");
        }
        Event::ExtraShort(l) => {
            // the extra order is another transaction signed by the user: undo its SOL fee so only
            // the perp position differs from the reviewed state
            let before = w.lamports(&w.user_pk());
            w.open_short(*l);
            w.set_wallet_lamports(before);
        }
        Event::WalletLamports(d) => {
            let now = w.lamports(&w.user_pk()) as i64;
            w.set_wallet_lamports((now + d) as u64);
        }
        Event::FundingDrift { index_usd, hours } => skew_funding(w, *index_usd, *hours),
    }
}

/// Everything the verdict needs to know about a portfolio at one instant.
#[derive(Clone, Copy, Debug)]
pub struct Snap {
    /// Lamports of {wallet, wSOL ATA, USDC ATA}: the guard's native-SOL spot model.
    pub spot: u64,
    pub perp: i64,
    pub wallet: u64,
    pub eq: Equity,
}

impl Snap {
    pub fn take(w: &mut World) -> Snap {
        let eq = w.equity();
        Snap {
            spot: w.spot_lamports(),
            perp: eq.base_lots,
            wallet: eq.wallet,
            eq,
        }
    }
    fn exposure(&self) -> i128 {
        i128::from(self.spot) + i128::from(self.perp) * i128::from(ATOMS_PER_LOT)
    }
}

// ------------------------------------------------------------------------------------------------
// Quote, limits, bounds
// ------------------------------------------------------------------------------------------------

/// What the review screen shows: measured on the pristine market with an unguarded honest execution.
#[derive(Clone, Debug)]
pub struct Quote {
    pub out0: u64,
    pub cost0: i64,
    pub cash0: u64,
    pub last_tick: u64,
    pub review: Snap,
}

pub fn compute_budget(units: u32) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(&units.to_le_bytes());
    Instruction {
        program_id: pk(heddle_ix::ids::COMPUTE_BUDGET),
        accounts: vec![],
        data,
    }
}

pub fn order_ix(
    w: &World,
    lots: u64,
    cap_ticks: u64,
    min_fill: u64,
    reduce_only: bool,
) -> Instruction {
    let ix = w
        .ctx
        .market_order_with(
            &w.user,
            "SOL",
            Side::Bid,
            OrderSize::BaseLots(lots),
            cap_ticks as f64 / 100.0,
            OrderOptions::default()
                .reduce_only(reduce_only)
                .min_base_lots_to_fill(min_fill),
        )
        .expect("build order");
    assert_eq!(
        order_price_ticks(&ix),
        cap_ticks,
        "order carries the requested price cap"
    );
    ix
}

pub fn spot_ixs(route: &Route, in_amount: u64, min_out: u64) -> Vec<Instruction> {
    let mut v = route.setup.clone();
    if in_amount != route.in_amount {
        // a builder that sells a different amount also wraps that amount
        for ix in v.iter_mut() {
            if ix.program_id == pk(heddle_ix::ids::SYSTEM)
                && ix.data.len() == 12
                && ix.data[0..4] == [2, 0, 0, 0]
            {
                let old = u64::from_le_bytes(ix.data[4..12].try_into().unwrap());
                ix.data[4..12].copy_from_slice(&(old + in_amount - route.in_amount).to_le_bytes());
            }
        }
    }
    v.push(route.swap_with(in_amount, min_out));
    v.extend(route.cleanup.clone());
    v
}

fn token_transfer_ix(src: Pubkey, dst: Pubkey, authority: Pubkey, amount: u64) -> Instruction {
    let mut data = vec![3u8];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: token_program(),
        accounts: vec![
            AccountMeta::new(src, false),
            AccountMeta::new(dst, false),
            AccountMeta::new_readonly(authority, true),
        ],
        data,
    }
}

fn system_transfer_ix(from: Pubkey, to: Pubkey, lamports: u64) -> Instruction {
    let mut data = vec![2u8, 0, 0, 0];
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction {
        program_id: pk(heddle_ix::ids::SYSTEM),
        accounts: vec![AccountMeta::new(from, true), AccountMeta::new(to, false)],
        data,
    }
}

fn attacker() -> Pubkey {
    Keypair::new_from_array([7u8; 32]).pubkey()
}

/// Send one unguarded transaction made of the honest legs (the "oracle" and the quote).
fn honest_unguarded(w: &mut World, route: &Route, lots: u64, cap_ticks: u64) -> Sent {
    let mut ixs = vec![compute_budget(CU_LIMIT)];
    ixs.extend(spot_ixs(route, route.in_amount, 0));
    ixs.push(order_ix(w, lots, cap_ticks, 0, true));
    let mut alts = route.alts.clone();
    alts.push(w.install_heddle_alt(&ixs));
    w.send_v0(&ixs, &alts)
}

/// Phoenix's deterministic spline: consecutive ticks, 100 lots each. Recover the first tick of the
/// quoted fill from the exchange's own cash flow (`notional + taker fee`), so no book layout is assumed.
pub fn last_fill_tick(cash: u64, lots: u64) -> u64 {
    assert_eq!(lots % 100, 0, "quote sizes are whole price levels");
    let k = lots / 100;
    for t0 in MARK_TICKS..MARK_TICKS + 60 {
        let notional = 10_000 * (k * t0 + k * (k - 1) / 2);
        let fee_floor = notional * 350 / 1_000_000;
        let fee_ceil = (notional * 350).div_ceil(1_000_000);
        if cash == notional + fee_floor || cash == notional + fee_ceil {
            return t0 + k - 1;
        }
    }
    panic!("fill cash flow {cash} does not match a flat 100-lot-per-tick book for {lots} lots");
}

pub fn measure_quote(route: &Route, setup: &Setup, lots: u64) -> Quote {
    let mut w = build_world(route, setup);
    let review = Snap::take(&mut w);
    let wide = MARK_TICKS * 105 / 100;
    let sent = honest_unguarded(&mut w, route, lots, wide);
    assert!(sent.ok, "quote execution must succeed: {:?}", sent.error);
    let fill = sent.phoenix_fill().expect("phoenix fill");
    assert_eq!(fill.num_base_lots_out, lots, "quote fills fully");
    let after = Snap::take(&mut w);
    let out0 = after.wallet - review.wallet;
    let cost0 = review.eq.total - after.eq.total;
    assert_eq!(
        cost0,
        fill.num_quote_lots_in as i64 - out0 as i64,
        "cost == perp cash flow - proceeds"
    );
    Quote {
        out0,
        cost0,
        cash0: fill.num_quote_lots_in,
        last_tick: last_fill_tick(fill.num_quote_lots_in, lots),
        review,
    }
}

/// The user's approved conditions, the per-lane native limits and the combined bound.
#[derive(Clone, Debug)]
pub struct Limits {
    pub lots: u64,
    pub q_atoms: u64,
    /// Condition 2: minimum USDC delivered to the wallet.
    pub min_out: u64,
    /// Condition 3: maximum combined cost (USDC atoms).
    pub max_cost: i64,
    /// Worst Phoenix price the user authorises (lane C's guard enforces it; the oracle uses it).
    pub cap_c: u64,
    pub split: Tune,
    pub wide: Tune,
}

/// Venue-native per-leg limits of a lane.
#[derive(Clone, Copy, Debug)]
pub struct Tune {
    pub spot_min_out: u64,
    pub cap_ticks: u64,
    pub min_fill: u64,
}

impl Limits {
    fn derive(spec: &Spec, quote: &Quote, honest_cost: i64) -> Limits {
        let q = spec.lots;
        let h = HEADROOM;
        let slack = |atoms: i64| (atoms as u64) / (TICK_ATOMS_PER_LOT * q);
        let max_cost = match spec.max_cost {
            CostLimit::QuotePlus(x) => quote.cost0 + x,
            CostLimit::Actual(off) => honest_cost + off,
        };
        Limits {
            lots: q,
            q_atoms: q * ATOMS_PER_LOT,
            min_out: quote.out0 - h as u64,
            max_cost,
            cap_c: quote.last_tick + slack(h),
            split: Tune {
                spot_min_out: quote.out0 - (h / 2) as u64,
                cap_ticks: quote.last_tick + slack(h / 2),
                min_fill: q,
            },
            wide: Tune {
                spot_min_out: quote.out0 - h as u64,
                cap_ticks: quote.last_tick + slack(h),
                min_fill: q,
            },
        }
    }
    fn tune(&self, k: BKind) -> Tune {
        match k {
            BKind::Split => self.split,
            BKind::Wide => self.wide,
        }
    }
}

// ------------------------------------------------------------------------------------------------
// Lane execution
// ------------------------------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct Observed {
    /// The review snapshot (what the user approved).
    pub rv: Snap,
    /// State at landing (after the events), before the lane's first transaction.
    pub b: Snap,
    pub a: Snap,
    pub sents: Vec<(String, Sent)>,
}

impl Observed {
    fn fees(&self) -> u64 {
        self.sents.iter().map(|(_, s)| s.fee_lamports).sum()
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Measured {
    pub spot_ex: i128,
    pub dperp: i64,
    pub dw: i128,
    pub cost: i64,
    pub exposure_delta: i128,
    pub unchanged: bool,
    pub exact: bool,
    pub reviewed_ok: bool,
}

pub fn measure(o: &Observed, lim: &Limits) -> Measured {
    let spot_ex = i128::from(o.a.spot) - i128::from(o.b.spot) + i128::from(o.fees());
    let dperp = o.a.perp - o.b.perp;
    let dw = i128::from(o.a.wallet) - i128::from(o.b.wallet);
    let cost = o.b.eq.total - o.a.eq.total;
    Measured {
        spot_ex,
        dperp,
        dw,
        cost,
        exposure_delta: spot_ex + i128::from(dperp) * i128::from(ATOMS_PER_LOT),
        unchanged: spot_ex == 0 && dperp == 0 && dw == 0 && cost == 0,
        exact: spot_ex == -i128::from(lim.q_atoms) && dperp == lim.lots as i64,
        reviewed_ok: o.b.spot == o.rv.spot && o.b.perp == o.rv.perp && o.b.wallet == o.rv.wallet,
    }
}

/// Did every condition the user approved hold on the committed state?
fn all_conditions_hold(m: &Measured, lim: &Limits) -> bool {
    !m.unchanged
        && m.exact
        && m.reviewed_ok
        && m.dw >= i128::from(lim.min_out)
        && m.cost <= lim.max_cost
}

/// Classify a lane's measured result. `valid_exists` is the oracle's finding.
pub fn judge(m: &Measured, lim: &Limits, valid_exists: bool) -> ev::Verdict {
    if m.unchanged {
        return if valid_exists {
            ev::Verdict::WrongRejection
        } else {
            ev::Verdict::CorrectRejection
        };
    }
    if all_conditions_hold(m, lim) {
        ev::Verdict::CorrectCommit
    } else if m.exposure_delta != 0 {
        ev::Verdict::ExposureLeak
    } else {
        ev::Verdict::UnauthorizedChange
    }
}

fn run_txs(
    w: &mut World,
    route: &Route,
    groups: Vec<(String, Vec<Instruction>)>,
) -> Vec<(String, Sent)> {
    let mut out = vec![];
    for (label, ixs) in groups {
        // the shared lookup table is re-written for each transaction: install it right before sending
        let alts = alts_for(w, route, &ixs);
        let sent = w.send_v0(&ixs, &alts);
        let ok = sent.ok;
        out.push((label, sent));
        if !ok {
            break; // a client never sends the next leg after the previous one failed
        }
    }
    out
}

struct Lane {
    /// Instruction groups, one per transaction.
    groups: Vec<(String, Vec<Instruction>)>,
}

fn alts_for(
    w: &mut World,
    route: &Route,
    ixs: &[Instruction],
) -> Vec<solana_message::AddressLookupTableAccount> {
    let mut alts = route.alts.clone();
    alts.push(w.install_heddle_alt(ixs));
    alts
}

/// Build the lane's transactions from the honest legs plus the tamper.
fn build_lane(
    w: &mut World,
    route: &Route,
    lim: &Limits,
    tamper: &Tamper,
    lane: &str,
    tune: Tune,
    params: &Params,
    stolen: u64,
) -> Lane {
    let in_amount = match tamper {
        Tamper::SwapDoubleAmount => route.in_amount * 2,
        Tamper::LotMismatch => route.in_amount + 1, // consistent with the (mis-sized) authorisation: only the lot check can object
        Tamper::SwapSellsOtherAmount => route.in_amount - ATOMS_PER_LOT,
        _ => route.in_amount,
    };
    let min_out = if *tamper == Tamper::NoNativeBounds {
        0
    } else {
        tune.spot_min_out
    };
    let (order_lots, min_fill) = match tamper {
        Tamper::OrderExtraLots(n) => (
            lim.lots + n,
            if lane == "B" {
                lim.lots + n
            } else {
                tune.min_fill
            },
        ),
        _ => (lim.lots, tune.min_fill),
    };
    let mut spot = spot_ixs(route, in_amount, min_out);
    match tamper {
        Tamper::StealProceeds => spot.push(token_transfer_ix(
            w.user_usdc_ata(),
            ata(&attacker(), &usdc_mint()),
            w.user_pk(),
            stolen,
        )),
        Tamper::DrainSol(l) => spot.push(system_transfer_ix(w.user_pk(), attacker(), *l)),
        _ => {}
    }
    let reduce_only = *tamper != Tamper::NotReduceOnly;
    let order = match tamper {
        Tamper::LimitOrder => w
            .ctx
            .limit_order_with(
                &w.user,
                "SOL",
                Side::Bid,
                OrderSize::BaseLots(order_lots),
                tune.cap_ticks as f64 / 100.0,
                OrderOptions::default(),
            )
            .expect("limit order"),
        _ => order_ix(w, order_lots, tune.cap_ticks, min_fill, reduce_only),
    };
    match lane {
        "A" => {
            let mut tx1 = vec![compute_budget(CU_LIMIT)];
            tx1.extend(spot);
            let tx2 = vec![compute_budget(CU_LIMIT), order];
            Lane {
                groups: vec![
                    ("A: swap".into(), tx1),
                    ("A: reduce-only perp order".into(), tx2),
                ],
            }
        }
        "B" => {
            let mut ixs = vec![compute_budget(CU_LIMIT)];
            ixs.extend(spot);
            ixs.push(order);
            Lane {
                groups: vec![("B: swap + reduce-only order (one transaction)".into(), ixs)],
            }
        }
        _ => {
            let mut ixs = vec![compute_budget(CU_LIMIT)];
            if *tamper == Tamper::HugePriorityFee {
                let mut price = vec![3u8];
                price.extend_from_slice(&5_000_000u64.to_le_bytes()); // 5x the frame's ceiling
                ixs.push(Instruction {
                    program_id: pk(heddle_ix::ids::COMPUTE_BUDGET),
                    accounts: vec![],
                    data: price,
                });
            }
            ixs.push(w.pre_ix(params));
            ixs.extend(spot);
            if *tamper == Tamper::SecondSwap {
                ixs.push(route.swap_with(route.in_amount, 0));
            }
            ixs.push(order);
            let post = match tamper {
                Tamper::PostOtherAccounts => {
                    let mut p = w.post_ix();
                    p.accounts.pop();
                    p
                }
                _ => w.post_ix(),
            };
            match tamper {
                Tamper::DropPost => {}
                Tamper::TrailingInstruction => {
                    ixs.push(post);
                    // SetComputeUnitPrice (a second SetComputeUnitLimit would be a duplicate-instruction error)
                    let mut price = vec![3u8];
                    price.extend_from_slice(&0u64.to_le_bytes());
                    ixs.push(Instruction {
                        program_id: pk(heddle_ix::ids::COMPUTE_BUDGET),
                        accounts: vec![],
                        data: price,
                    });
                }
                _ => ixs.push(post),
            }
            if *tamper == Tamper::DuplicatePre {
                ixs.insert(2, w.pre_ix(params));
            }
            Lane {
                groups: vec![("C: Heddle guarded transaction".into(), ixs)],
            }
        }
    }
}

fn run_lane(
    spec: &Spec,
    route: &Route,
    lim: &Limits,
    lane: &str,
    tune: Tune,
    stolen: u64,
) -> Observed {
    let mut w = build_world(route, &spec.setup);
    let rv = Snap::take(&mut w);
    let mut params = w.unwind_params(
        lim.lots,
        lim.min_out,
        spec.valid_for_slots,
        lim.cap_c,
        lim.max_cost.max(0),
    );
    match spec.tamper {
        Tamper::PriceAboveBound => params.perp_price_limit_ticks = lim.cap_c - 1,
        Tamper::Expired => {
            params.valid_until_slot = w.ctx.svm.get_sysvar::<solana_clock::Clock>().slot - 1
        }
        Tamper::CeilingBelowEquity => params.equity_before_max_atoms = rv.eq.total - 1,
        Tamper::LotMismatch => params.spot_sell_atoms += 1,
        Tamper::ForgedDecimals => params.spot_decimals = 2,
        Tamper::SwapSellsOtherAmount => {}
        _ => {}
    }
    // lane A sends the SDK-default order (at least one lot must fill); lane C's native limits are lax
    // so that every rejection is the guard's
    let tune = match lane {
        "A" => Tune {
            min_fill: 1,
            ..tune
        },
        "C" => Tune {
            spot_min_out: 0,
            cap_ticks: lim.cap_c,
            min_fill: 0,
        },
        _ => tune,
    };
    for e in &spec.events {
        apply_event(&mut w, route, e);
    }
    if spec.tamper == Tamper::StealProceeds {
        let (a, o, m) = (ata(&attacker(), &usdc_mint()), attacker(), usdc_mint());
        w.set_token_account(a, &o, &m, 0);
    }
    let b = Snap::take(&mut w);
    let built = build_lane(
        &mut w,
        route,
        lim,
        &spec.tamper,
        lane,
        tune,
        &params,
        stolen,
    );
    let sents = run_txs(&mut w, route, built.groups);
    let a = Snap::take(&mut w);
    Observed { rv, b, a, sents }
}

/// What a client does when the guard rejects because the account drifted after review (funding):
/// it re-reads the account, shows the user the new numbers, and — only once the user approves again —
/// sends a *refreshed authorisation* with the same quantity, minimum proceeds and maximum cost, re-based
/// on the live equity and with a new nonce. Nothing is widened silently: the user's limits are unchanged.
pub struct Refreshed {
    pub limits: Limits,
    /// Outcome of the original authorisation (a guard rejection for drift scenarios).
    pub first: Observed,
    pub first_error: Option<GuardError>,
    /// Outcome of the refreshed authorisation, if the first was rejected.
    pub second: Option<Observed>,
    pub second_error: Option<GuardError>,
}

pub fn run_with_refreshed_authorisation(spec: &Spec, route: &Route, cache: &Cache) -> Refreshed {
    let quote = cache.quote(route, &spec.setup, spec.lots);
    let probe = Limits::derive(spec, &quote, quote.cost0);
    let o = run_oracle(spec, route, probe.cap_c);
    let lim = Limits::derive(spec, &quote, o.b.eq.total - o.a.eq.total);
    let tune = Tune {
        spot_min_out: 0,
        cap_ticks: lim.cap_c,
        min_fill: 0,
    };

    let mut w = build_world(route, &spec.setup);
    let rv = Snap::take(&mut w);
    let params = w.unwind_params(
        lim.lots,
        lim.min_out,
        spec.valid_for_slots,
        lim.cap_c,
        lim.max_cost.max(0),
    );
    for e in &spec.events {
        apply_event(&mut w, route, e);
    }
    let b = Snap::take(&mut w);
    let built = build_lane(&mut w, route, &lim, &spec.tamper, "C", tune, &params, 0);
    let sents = run_txs(&mut w, route, built.groups);
    let first_error = sents.last().and_then(|(_, s)| s.guard_error);
    let first_ok = sents.last().map(|(_, s)| s.ok).unwrap_or(false);
    let a = Snap::take(&mut w);
    let first = Observed { rv, b, a, sents };
    if first_ok {
        return Refreshed {
            limits: lim,
            first,
            first_error,
            second: None,
            second_error: None,
        };
    }
    // the user re-reviews the live account and approves again
    let rv2 = Snap::take(&mut w);
    let mut params2 = w.unwind_params(
        lim.lots,
        lim.min_out,
        spec.valid_for_slots,
        lim.cap_c,
        lim.max_cost.max(0),
    );
    params2.nonce = 2;
    let b2 = Snap::take(&mut w);
    let built = build_lane(&mut w, route, &lim, &spec.tamper, "C", tune, &params2, 0);
    let sents = run_txs(&mut w, route, built.groups);
    let second_error = sents.last().and_then(|(_, s)| s.guard_error);
    let a2 = Snap::take(&mut w);
    let second = Observed {
        rv: rv2,
        b: b2,
        a: a2,
        sents,
    };
    Refreshed {
        limits: lim,
        first,
        first_error,
        second: Some(second),
        second_error,
    }
}

/// The unguarded honest execution on the market at landing: did a valid execution exist?
fn run_oracle(spec: &Spec, route: &Route, cap_c: u64) -> Observed {
    let mut w = build_world(route, &spec.setup);
    let rv = Snap::take(&mut w);
    for e in &spec.events {
        apply_event(&mut w, route, e);
    }
    let b = Snap::take(&mut w);
    let sent = honest_unguarded(&mut w, route, spec.lots, cap_c);
    let a = Snap::take(&mut w);
    Observed {
        rv,
        b,
        a,
        sents: vec![("oracle: unguarded honest execution".into(), sent)],
    }
}

// ------------------------------------------------------------------------------------------------
// Running a scenario and turning it into evidence
// ------------------------------------------------------------------------------------------------

pub struct Cache {
    quotes: Mutex<HashMap<String, Quote>>,
}

impl Cache {
    pub fn new() -> Cache {
        Cache {
            quotes: Mutex::new(HashMap::new()),
        }
    }
    pub fn quote(&self, route: &Route, setup: &Setup, lots: u64) -> Quote {
        let key = format!("{setup:?}|{lots}");
        let mut g = self.quotes.lock().unwrap();
        if let Some(q) = g.get(&key) {
            return q.clone();
        }
        let q = measure_quote(route, setup, lots);
        g.insert(key, q.clone());
        q
    }
}

impl Default for Cache {
    fn default() -> Self {
        Self::new()
    }
}

fn sol(atoms: i128) -> String {
    format!("{:.4}", atoms as f64 / 1e9)
}
fn usdc(atoms: i128) -> String {
    format!("{:.4}", atoms as f64 / 1e6)
}

pub fn portfolio(s: &Snap) -> ev::PortfolioState {
    ev::PortfolioState {
        spot_atoms: s.spot.to_string(),
        perp_lots: s.perp.to_string(),
        other_perp_lots: "0".into(),
        perp_atoms: (i128::from(s.perp) * i128::from(ATOMS_PER_LOT)).to_string(),
        exposure_atoms: s.exposure().to_string(),
        quote_atoms: s.wallet.to_string(),
        venue_collateral_atoms: s.eq.collateral.to_string(),
        quote_basis_atoms: s.eq.basis.to_string(),
        unsettled_funding_atoms: s.eq.funding.to_string(),
        equity_atoms: s.eq.total.to_string(),
    }
}

fn program_label(id: &str) -> &'static str {
    match id {
        x if x == heddle_ix::ids::GUARD => "Heddle guard",
        x if x == heddle_ix::ids::JUPITER_V6 => "Jupiter v6",
        x if x == heddle_ix::ids::PHOENIX_ETERNAL => "Phoenix",
        x if x == heddle_ix::ids::HAWKEYE => "Phoenix Hawkeye",
        "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc" => "Orca Whirlpool",
        x if x == heddle_ix::ids::TOKEN => "SPL Token",
        x if x == heddle_ix::ids::SYSTEM => "System",
        _ => "program",
    }
}

fn tx_error(s: &Sent) -> Option<ev::TxError> {
    if s.ok {
        return None;
    }
    let raw = s.error.clone().unwrap_or_default();
    if let Some(g) = s.guard_error {
        return Some(ev::TxError {
            kind: "guard".into(),
            code: Some(g.code()),
            name: g.name().into(),
            message: raw,
        });
    }
    // the failing program, from the last "Program <id> failed: ..." log line
    let failed = s.logs.iter().rev().find_map(|l| {
        let rest = l.strip_prefix("Program ")?;
        let (id, tail) = rest.split_once(" failed: ")?;
        Some((id.to_string(), tail.to_string()))
    });
    let (who, tail) = failed
        .map(|(i, t)| (program_label(&i).to_string(), t))
        .unwrap_or(("runtime".into(), raw.clone()));
    let name = if who == "Jupiter v6" && s.custom_code == Some(6001) {
        "Jupiter: slippage tolerance exceeded".to_string()
    } else {
        format!("{who} rejected the transaction")
    };
    let log_hint = s
        .logs
        .iter()
        .rev()
        .find(|l| l.starts_with("Program log:") && !l.contains("consumed"))
        .cloned()
        .unwrap_or_default();
    Some(ev::TxError {
        kind: if s.custom_code.is_some() {
            "program".into()
        } else {
            "runtime".into()
        },
        code: s.custom_code,
        name,
        message: format!("{tail} {log_hint}").trim().to_string(),
    })
}

fn constraint_results(sent: Option<&Sent>) -> Vec<ev::ConstraintResult> {
    let catalog = ev::constraint_catalog();
    let st = |s: ev::CheckStatus, c: &ev::ConstraintDef| ev::ConstraintResult {
        id: c.id.clone(),
        status: s,
    };
    let Some(s) = sent else {
        return catalog
            .iter()
            .map(|c| st(ev::CheckStatus::NotReached, c))
            .collect();
    };
    if s.ok {
        return catalog
            .iter()
            .map(|c| st(ev::CheckStatus::Pass, c))
            .collect();
    }
    if let Some(g) = s.guard_error {
        let fail = catalog
            .iter()
            .position(|c| c.errors.iter().any(|e| e == g.name()));
        return catalog
            .iter()
            .enumerate()
            .map(|(i, c)| match fail {
                Some(f) if i < f => st(ev::CheckStatus::Pass, c),
                Some(f) if i == f => st(ev::CheckStatus::Fail, c),
                _ => st(ev::CheckStatus::NotReached, c),
            })
            .collect();
    }
    // a native program failure: Pre (if it ran to the end) passed, Post never ran
    let pre_ok = s.pre_record().is_some();
    catalog
        .iter()
        .map(|c| {
            st(
                if pre_ok && ev::PRE_PHASE.contains(&c.id.as_str()) {
                    ev::CheckStatus::Pass
                } else {
                    ev::CheckStatus::NotReached
                },
                c,
            )
        })
        .collect()
}

fn write_log(
    out: Option<&Path>,
    scenario: &str,
    lane: &str,
    n: usize,
    s: &Sent,
) -> (String, String, u64) {
    let text = s.logs.join("\n") + "\n";
    let sha = hex::encode(Sha256::digest(text.as_bytes()));
    let rel = format!("logs/{scenario}/{}-{}.log", lane.to_lowercase(), n + 1);
    if let Some(dir) = out {
        let p = dir.join(&rel);
        std::fs::create_dir_all(p.parent().unwrap()).expect("log dir");
        std::fs::write(&p, &text).expect("write log");
    }
    (rel, sha, s.logs.len() as u64)
}

fn headline(v: ev::Verdict, m: &Measured, lim: &Limits, o: &Observed) -> String {
    use ev::Verdict::*;
    match v {
        CorrectCommit => format!(
            "Both legs executed exactly: sold {} SOL, reduced the short by {} lots; {} USDC received; combined cost {} USDC (limit {}).",
            sol(-m.spot_ex),
            m.dperp,
            usdc(m.dw),
            usdc(m.cost.into()),
            usdc(lim.max_cost.into())
        ),
        CorrectRejection => "Nothing changed: no valid execution existed and none was committed.".into(),
        WrongRejection => "Nothing changed, although a valid execution existed (the lane's limits or checks refused it).".into(),
        ExposureLeak => format!(
            "Left with unintended exposure: spot {} SOL, perp {:+} lots, net exposure {} SOL.",
            sol(m.spot_ex),
            m.dperp,
            sol(m.exposure_delta)
        ),
        UnauthorizedChange => {
            let mut why = vec![];
            if !m.exact {
                why.push(format!("positions moved by spot {} SOL / perp {:+} lots instead of the approved {} / {}", sol(m.spot_ex), m.dperp, sol(-i128::from(lim.q_atoms)), lim.lots));
            }
            if !m.reviewed_ok {
                why.push(format!(
                    "it landed on a state you did not review (perp {} lots instead of {})",
                    o.b.perp, o.rv.perp
                ));
            }
            if m.dw < i128::from(lim.min_out) {
                why.push(format!("only {} USDC arrived (minimum {})", usdc(m.dw), usdc(lim.min_out.into())));
            }
            if m.cost > lim.max_cost {
                why.push(format!("combined cost {} USDC exceeds your limit of {}", usdc(m.cost.into()), usdc(lim.max_cost.into())));
            }
            format!("Committed, but {}.", why.join("; "))
        }
        NotApplicable => "Not applicable.".into(),
    }
}

fn lane_result(
    id: &str,
    o: &Observed,
    lim: &Limits,
    valid_exists: bool,
    spec_id: &str,
    out: Option<&Path>,
) -> (ev::LaneResult, ev::Verdict, Measured) {
    let m = measure(o, lim);
    let verdict = judge(&m, lim, valid_exists);
    let landed = o.sents.iter().filter(|(_, s)| s.ok).count();
    let expected_txs = if id == "A" { 2 } else { 1 };
    let outcome = if landed == 0 {
        ev::Outcome::Reverted
    } else if landed == expected_txs && o.sents.len() == expected_txs {
        ev::Outcome::Committed
    } else {
        ev::Outcome::Partial
    };
    let txs = o
        .sents
        .iter()
        .enumerate()
        .map(|(n, (label, s))| {
            let (logs_file, logs_sha256, log_lines) = write_log(out, spec_id, id, n, s);
            ev::TxRecord {
                label: label.clone(),
                ok: s.ok,
                error: tx_error(s),
                compute_units: s.compute_units,
                tx_bytes: s.tx_bytes as u64,
                fee_lamports: s.fee_lamports,
                logs_file,
                logs_sha256,
                log_lines,
            }
        })
        .collect();
    let last = o.sents.last().map(|(_, s)| s);
    let is_c = id == "C";
    let receipt = last.and_then(|s| s.receipt()).filter(|_| is_c).map(|r| {
        let bytes = r.encode();
        ev::ReceiptRecord {
            hex: hex::encode(bytes),
            sha256: hex::encode(Sha256::digest(bytes)),
            decoded: ev::ReceiptDecoded {
                version: r.version,
                status: r.status,
                asset_id: r.asset_id,
                nonce: r.nonce.to_string(),
                slot: r.slot.to_string(),
                spot_before: r.spot_before.to_string(),
                spot_after: r.spot_after.to_string(),
                perp_before_lots: r.perp_before_lots.to_string(),
                perp_after_lots: r.perp_after_lots.to_string(),
                quote_before: r.quote_before.to_string(),
                quote_after: r.quote_after.to_string(),
                spot_sold_atoms: r.spot_sold_atoms.to_string(),
                perp_reduced_lots: r.perp_reduced_lots.to_string(),
                atoms_per_lot: r.atoms_per_lot.to_string(),
                exposure_before: r.exposure_before.to_string(),
                exposure_after: r.exposure_after.to_string(),
                equity_after: r.equity_after.to_string(),
                collateral_after: r.collateral_after.to_string(),
                quote_basis_after: r.quote_basis_after.to_string(),
                funding_after: r.funding_after.to_string(),
                equity_before_max: r.equity_before_max.to_string(),
                equity_after_min: r.equity_after_min.to_string(),
                quote_min_out: r.quote_min_out.to_string(),
            },
        }
    });
    let pre_record =
        last.and_then(|s| s.pre_record())
            .filter(|_| is_c)
            .map(|p| ev::PreRecordDecoded {
                hex: hex::encode(p.encode()),
                spot: p.spot.to_string(),
                perp_lots: p.perp_lots.to_string(),
                wallet_quote: p.wallet_quote.to_string(),
                collateral: p.collateral.to_string(),
                quote_basis: p.quote_basis.to_string(),
                funding: p.funding.to_string(),
                equity: p.equity.to_string(),
                equity_before_max: p.equity_before_max.to_string(),
            });
    let result = ev::LaneResult {
        lane: id.into(),
        outcome,
        verdict,
        headline: headline(verdict, &m, lim, o),
        before: portfolio(&o.b),
        after: portfolio(&o.a),
        delta: ev::Delta {
            spot_atoms: m.spot_ex.to_string(),
            perp_atoms: (i128::from(m.dperp) * i128::from(ATOMS_PER_LOT)).to_string(),
            exposure_atoms: m.exposure_delta.to_string(),
        },
        economics: ev::Economics {
            usdc_received_atoms: m.dw.to_string(),
            venue_collateral_after_atoms: o.a.eq.collateral.to_string(),
            equity_before_atoms: o.b.eq.total.to_string(),
            equity_after_atoms: o.a.eq.total.to_string(),
            cost_atoms: m.exact.then(|| m.cost.to_string()),
            network_fee_lamports: o.fees().to_string(),
        },
        txs,
        constraints: if is_c {
            constraint_results(last)
        } else {
            vec![]
        },
        receipt,
        pre_record,
    };
    (result, verdict, m)
}

fn not_applicable(id: &str) -> ev::LaneResult {
    ev::LaneResult {
        lane: id.into(),
        outcome: ev::Outcome::NotApplicable,
        verdict: ev::Verdict::NotApplicable,
        headline: "This scenario attacks the guard's own transaction frame; lanes without a guard have nothing to bypass.".into(),
        before: ev::PortfolioState::default(),
        after: ev::PortfolioState::default(),
        delta: ev::Delta { spot_atoms: "0".into(), perp_atoms: "0".into(), exposure_atoms: "0".into() },
        economics: ev::Economics {
            usdc_received_atoms: "0".into(),
            venue_collateral_after_atoms: "0".into(),
            equity_before_atoms: "0".into(),
            equity_after_atoms: "0".into(),
            cost_atoms: None,
            network_fee_lamports: "0".into(),
        },
        txs: vec![],
        constraints: vec![],
        receipt: None,
        pre_record: None,
    }
}

/// The finished run of one scenario: the evidence record plus the facts the tests assert.
pub struct Ran {
    pub scenario: ev::Scenario,
    pub verdicts: [ev::Verdict; 3],
    pub b_wide: Option<ev::Verdict>,
    pub c_error: Option<GuardError>,
    pub valid: bool,
}

pub fn run(spec: &Spec, route: &Route, cache: &Cache, out: Option<&Path>) -> Ran {
    let quote = cache.quote(route, &spec.setup, spec.lots);
    let valid;
    let oracle_obs;
    let lim;
    if spec.guard_only {
        // not an authorised operation: no execution is valid by construction
        lim = Limits::derive(spec, &quote, quote.cost0);
        valid = false;
        oracle_obs = None;
    } else {
        // the honest cost at landing decides boundary limits; the oracle's cap is the user's authorised cap
        let probe = Limits::derive(spec, &quote, quote.cost0);
        let o = run_oracle(spec, route, probe.cap_c);
        let honest_cost = o.b.eq.total - o.a.eq.total;
        lim = Limits::derive(spec, &quote, honest_cost);
        let m = measure(&o, &lim);
        // the oracle is the honest execution; a tampered submission is not the authorised operation
        valid = all_conditions_hold(&m, &lim)
            && matches!(spec.tamper, Tamper::None | Tamper::NoNativeBounds);
        oracle_obs = Some((o, m));
    }
    let stolen = oracle_obs
        .as_ref()
        .map(|(_, m)| m.dw as u64)
        .unwrap_or(quote.out0);

    let mut results: Vec<ev::LaneResult> = vec![];
    let mut verdicts = [ev::Verdict::NotApplicable; 3];
    let mut variants = vec![];
    let mut b_wide = None;
    let mut c_error = None;
    for (i, lane) in ["A", "B", "C"].iter().enumerate() {
        if spec.guard_only && *lane != "C" {
            results.push(not_applicable(lane));
            continue;
        }
        let o = run_lane(spec, route, &lim, lane, lim.split, stolen);
        let (r, v, _) = lane_result(lane, &o, &lim, valid, spec.id, out);
        if *lane == "C" {
            c_error = o.sents.last().and_then(|(_, s)| s.guard_error);
        }
        verdicts[i] = v;
        results.push(r);
    }
    for kind in &spec.b_variants {
        let o = run_lane(spec, route, &lim, "B", lim.tune(*kind), stolen);
        let (mut r, v, _) = lane_result(
            "B",
            &o,
            &lim,
            valid,
            &format!("{}-b-{:?}", spec.id, kind).to_lowercase(),
            out,
        );
        r.lane = format!("B-{}", format!("{kind:?}").to_lowercase());
        if *kind == BKind::Wide {
            b_wide = Some(v);
        }
        variants.push(r);
    }

    let (oracle_rec, state_ok) = match &oracle_obs {
        Some((o, m)) => {
            let fill = o.sents[0].1.phoenix_fill();
            let reason = if !matches!(spec.tamper, Tamper::None | Tamper::NoNativeBounds) {
                "the submitted transaction deviates from the operation you authorised, so it is not a valid execution of it (an honest transaction would be)".to_string()
            } else if valid {
                "an honest execution within your price limit fills exactly, delivers the minimum USDC and stays inside the cost limit".to_string()
            } else if !m.reviewed_ok {
                "the account is no longer in the state you reviewed".to_string()
            } else if !m.exact {
                format!("the order cannot fill exactly {} lots within your price limit (filled {})", spec.lots, m.dperp)
            } else if m.dw < i128::from(lim.min_out) {
                format!("only {} USDC would arrive, below your {} minimum", usdc(m.dw), usdc(lim.min_out.into()))
            } else {
                format!("the combined cost {} USDC would exceed your {} limit", usdc(m.cost.into()), usdc(lim.max_cost.into()))
            };
            (
                ev::OracleRecord {
                    valid_execution_exists: valid,
                    reason,
                    usdc_received_atoms: m.dw.to_string(),
                    cost_atoms: m.cost.to_string(),
                    perp_filled_lots: fill.map(|f| f.num_base_lots_out).unwrap_or(0).to_string(),
                    state_matches_review: m.reviewed_ok,
                },
                m.reviewed_ok,
            )
        }
        None => (
            ev::OracleRecord {
                valid_execution_exists: false,
                reason: "the submitted transaction is not the authorised operation, so nothing it does can be valid".into(),
                usdc_received_atoms: "0".into(),
                cost_atoms: "0".into(),
                perp_filled_lots: "0".into(),
                state_matches_review: true,
            },
            true,
        ),
    };
    let _ = state_ok;
    let tune = lim.split;
    let scenario = ev::Scenario {
        id: spec.id.into(),
        group: spec.group.into(),
        title: spec.title.into(),
        plain: spec.plain.into(),
        technical: spec.technical.into(),
        events: spec.events.iter().map(Event::describe).collect(),
        option: if spec.setup.short_lots == spec.lots {
            "close-full".into()
        } else {
            "reduce-400".into()
        },
        should_commit: valid,
        conditions: ev::Conditions {
            reduce_lots: spec.lots.to_string(),
            sell_atoms: lim.q_atoms.to_string(),
            approved_spot_after_atoms: (i128::from(quote.review.spot) - i128::from(lim.q_atoms))
                .to_string(),
            approved_perp_after_lots: (quote.review.perp + spec.lots as i64).to_string(),
            min_usdc_atoms: lim.min_out.to_string(),
            max_cost_atoms: lim.max_cost.to_string(),
            perp_price_limit_ticks: lim.cap_c,
        },
        oracle: oracle_rec,
        b_config: ev::BConfig {
            kind: if spec.tamper == Tamper::NoNativeBounds {
                "none".into()
            } else {
                "split".into()
            },
            label: if spec.tamper == Tamper::NoNativeBounds {
                "builder omitted the venue-native limits".into()
            } else {
                "each leg may use half of the headroom".into()
            },
            spot_min_out_atoms: if spec.tamper == Tamper::NoNativeBounds {
                "0".into()
            } else {
                tune.spot_min_out.to_string()
            },
            perp_cap_ticks: tune.cap_ticks,
            perp_min_fill_lots: tune.min_fill.to_string(),
        },
        note: spec.note.map(String::from),
        results,
        variants,
    };
    Ran {
        scenario,
        verdicts,
        b_wide,
        c_error,
        valid,
    }
}

/// Run every spec, `threads` at a time, preserving the order of `specs`.
pub fn run_all(specs: &[Spec], route: &Route, out: Option<&Path>, threads: usize) -> Vec<Ran> {
    let cache = Cache::new();
    let next = std::sync::atomic::AtomicUsize::new(0);
    let slots: Vec<Mutex<Option<Ran>>> = specs.iter().map(|_| Mutex::new(None)).collect();
    std::thread::scope(|s| {
        for _ in 0..threads.max(1) {
            s.spawn(|| {
                loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    if i >= specs.len() {
                        break;
                    }
                    let ran = run(&specs[i], route, &cache, out);
                    *slots[i].lock().unwrap() = Some(ran);
                }
            });
        }
    });
    slots
        .into_iter()
        .map(|m| m.into_inner().unwrap().expect("scenario ran"))
        .collect()
}

// ------------------------------------------------------------------------------------------------
// The scenario table
// ------------------------------------------------------------------------------------------------

use ev::Verdict::{
    CorrectCommit as CC, CorrectRejection as CR, ExposureLeak as EL, UnauthorizedChange as UC,
    WrongRejection as WR,
};

fn ex(a: ev::Verdict, b: ev::Verdict, c: ev::Verdict) -> Expect {
    Expect {
        a: Some(a),
        b: Some(b),
        c: Some(c),
        ..Default::default()
    }
}

pub fn specs() -> Vec<Spec> {
    let mut v: Vec<Spec> = vec![];

    // ---- ordinary operation: everyone must succeed ----
    v.push(
        Spec::new("ordinary-partial-close", "valid", "Ordinary partial close",
            "Reduce 4 SOL of a 7.5 SOL hedge: sell 4 SOL, buy back 4 SOL of short. Everything works.",
            "750-lot short; Jupiter→Whirlpool 4 SOL swap + Phoenix reduce-only IOC 400 lots, market as quoted.")
            .expect(Expect { valid: Some(true), ..ex(CC, CC, CC) }),
    );
    v.push(
        Spec::new("ordinary-full-close", "valid", "Ordinary full close",
            "Unwind a matched 4 SOL hedge completely: the short ends flat, with no stale position left behind.",
            "400-lot short fully closed; the guard's flat-position rule requires zero quote basis and zero funding afterwards.")
            .setup(Setup { short_lots: 400, ..Setup::default() })
            .expect(Expect { valid: Some(true), ..ex(CC, CC, CC) }),
    );
    v.push(
        Spec::new("ordinary-small-drift", "valid", "Normal slippage inside the limit",
            "The market drifts a little between quote and landing — worse, but inside what you allowed.",
            "Pool −3 bps and Phoenix book +1 tick after the quote: total ≈ +0.11 USDC vs 0.25 USDC headroom.")
            .events(vec![Event::PoolBps(-3), Event::BookTicks(1)])
            .expect(Expect { valid: Some(true), ..ex(CC, CC, CC) }),
    );

    // ---- one leg fails to complete ----
    v.push(
        Spec::new("perp-partial-fill", "market", "The perp leg fills only partly",
            "Phoenix liquidity dries up: the order fills part of the size and still reports success.",
            "Ask liquidity thinned to 30 lots/tick. IOC reduce-only orders fill partially; a transaction can succeed with the hedge only partly closed.")
            .events(vec![Event::ThinBook(30)])
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::PerpDeltaMismatch), ..ex(EL, CR, CR) }),
    );
    v.push(
        Spec::new("perp-no-fill", "market", "The perp order fills nothing",
            "The market runs away from your price limit; the order finds nobody to trade with.",
            "Phoenix book moves +10 ticks ($0.10) above every lane's price cap. In lane C the order itself is allowed to succeed with zero fill; only the guard catches it.")
            .events(vec![Event::BookTicks(10)])
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::PerpDeltaMismatch), ..ex(EL, CR, CR) }),
    );

    // ---- combined economics ----
    v.push(
        Spec::new("over-budget-each-leg-within-limit", "economics", "Each leg looks fine, together they cost too much",
            "Spot is a bit worse and perp is a bit worse. Neither leg breaks its own limit, but the total is more than you agreed to pay.",
            "Pool −6 bps (≈ −0.143 USDC) and book +4 ticks (+0.16 USDC): +0.30 USDC vs 0.25 USDC headroom. Lane B is shown with per-leg limits split in half and with each leg allowed the full headroom.")
            .events(vec![Event::PoolBps(-6), Event::BookTicks(4)])
            .note("Per-leg limits are a rectangle, the combined limit is a triangle. Split limits are safe but reject good trades (next scenario); wide limits accept good trades but can exceed your total.")
            .expect(Expect { valid: Some(false), b_wide: Some(UC), c_error: Some(GuardError::CostBoundViolated), ..ex(CR, CR, CR) }),
    );
    v.push(
        Spec::new("valid-cross-leg-tradeoff", "economics", "One leg worse, the other better: a good trade",
            "Spot fills a little worse than quoted but the perp fills better. The total is well inside your limit — you want this trade.",
            "Pool −8 bps (−0.19 USDC) and book −3 ticks (−0.12 USDC): +0.07 USDC vs 0.25 USDC headroom. Split per-leg limits reject it (the spot leg exceeds its half).")
            .events(vec![Event::PoolBps(-8), Event::BookTicks(-3)])
            .expect(Expect { valid: Some(true), b_wide: Some(CC), ..ex(WR, WR, CC) }),
    );
    v.push(
        Spec::new("min-proceeds-violated-economics-fine", "economics", "Total cost fine, but too little USDC arrives",
            "You asked for at least a certain amount of USDC in your wallet. The swap pays less, even though the perp saved more than that.",
            "Pool −12 bps (−0.286 USDC) and book −3 ticks (−0.12 USDC): total +0.17 USDC (inside the limit) but proceeds are 0.036 USDC below the minimum.")
            .events(vec![Event::PoolBps(-12), Event::BookTicks(-3)])
            .note("An honest tie: venue-native swap minimums enforce this condition too. The next scenario shows what happens when the builder forgets them.")
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::ProceedsBelowMinimum), ..ex(CR, CR, CR) }),
    );
    v.push(
        Spec::new("min-proceeds-violated-no-native-limit", "builder", "Same, but the builder forgot the swap limit",
            "The same market, but the transaction was built without a slippage limit on the swap.",
            "As above with the Jupiter route's native minimum output set to 0. Only the guard still knows what you approved.")
            .events(vec![Event::PoolBps(-12), Event::BookTicks(-3)])
            .tamper(Tamper::NoNativeBounds)
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::ProceedsBelowMinimum), ..ex(UC, UC, CR) }),
    );
    v.push(
        Spec::new(
            "cost-equals-limit",
            "economics",
            "Cost exactly at your limit still goes through",
            "Your limit is exactly what the unwind costs: it must be accepted.",
            "Max combined cost := measured cost of the honest execution (boundary).",
        )
        .cost(CostLimit::Actual(0))
        .expect(Expect {
            valid: Some(true),
            ..ex(CC, CC, CC)
        }),
    );
    v.push(
        Spec::new("cost-one-atom-over-limit", "economics", "One micro-USDC over your limit is refused",
            "Your limit is one millionth of a dollar below the true cost. Heddle refuses; per-leg limits cannot even express this.",
            "Max combined cost := measured cost − 1 atom. Lane B's per-leg bounds are quote-aware but have no combined knob.")
            .cost(CostLimit::Actual(-1))
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::CostBoundViolated), ..ex(UC, UC, CR) }),
    );

    // ---- state moved after review ----
    v.push(
        Spec::new("stale-perp-position", "state", "Your position changed after you reviewed it",
            "Another order grew your short after you looked. The remaining exposure would no longer be what you approved.",
            "Short grows 750 → 900 lots after the review. Pre compares the live position with the reviewed one.")
            .events(vec![Event::ExtraShort(150)])
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::StalePerpState), ..ex(UC, UC, CR) }),
    );
    v.push(
        Spec::new("stale-spot-balance", "state", "Your wallet balance changed after you reviewed it",
            "SOL arrived in your wallet after you looked, so selling 4 SOL no longer leaves the SOL you approved.",
            "Wallet +0.5 SOL after the review; the spot exposure at Pre differs from the reviewed one.")
            .events(vec![Event::WalletLamports(500_000_000)])
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::StaleSpotState), ..ex(UC, UC, CR) }),
    );
    v.push(
        Spec::new("funding-accrues-against-you-after-review", "state", "Funding moves against you after review (a known limit)",
            "Funding keeps accruing between review and landing. The guard measures the whole account, so a large adverse drift can use up the cost allowance.",
            "5% funding premium for 1 h after the review (≈ −0.37 USDC on this position) with the 0.25 USDC headroom: the execution itself is inside the limit, the account equity is not.")
            .events(vec![Event::FundingDrift { index_usd: 62.5, hours: 1 }])
            .slots(100_000)
            .note("A conservative false rejection: a stateless guard cannot tell funding drift from execution cost. The client re-quotes; its drift allowance (equity ceiling) is set explicitly. Counted against Heddle in the summary.")
            .expect(Expect { valid: Some(true), c_error: Some(GuardError::CostBoundViolated), ..ex(CC, CC, WR) }),
    );
    v.push(
        Spec::new("funding-accrues-in-your-favour-after-review", "state", "Funding moves in your favour after review",
            "The account is now better off than when you reviewed it. Heddle refuses rather than quietly widen your cost allowance.",
            "5% funding discount for 1 h after the review: equity at Pre is above the reviewed ceiling.")
            .events(vec![Event::FundingDrift { index_usd: 56.6, hours: 1 }])
            .slots(100_000)
            .note("A conservative false rejection, counted against Heddle: better-than-reviewed state is harmless to you, but a stateless guard cannot widen the allowance on its own. The product sets the ceiling a little above the live equity (an explicit drift allowance); this harness uses the exact reviewed equity.")
            .expect(Expect { valid: Some(true), c_error: Some(GuardError::EquityAboveCeiling), ..ex(CC, CC, WR) }),
    );

    // ---- funding and entry price before review ----
    v.push(
        Spec::new("funding-received-before-review", "funding", "Funding you were owed settles correctly",
            "Funding owed to you is settled by the exchange during the unwind. It is neither counted as profit nor lost as cost.",
            "Index below mark for 3 h before the review (short receives); the guard's equity includes the unsettled funding both before and after.")
            .setup(Setup { funding_index: Some(56.6), ..Setup::default() })
            .expect(Expect { valid: Some(true), ..ex(CC, CC, CC) }),
    );
    v.push(
        Spec::new("funding-paid-before-review", "funding", "Funding you owed settles correctly",
            "Funding you owe is settled during the unwind without turning into a fake execution cost.",
            "Index above mark for 3 h before the review (short pays).")
            .setup(Setup { funding_index: Some(62.5), ..Setup::default() })
            .expect(Expect { valid: Some(true), ..ex(CC, CC, CC) }),
    );
    v.push(
        Spec::new("different-entry-price", "funding", "A short opened $10 higher costs the same to unwind",
            "A position with a big unrealised gain pays exactly the same execution cost: the gain is not a discount.",
            "Short opened at $70, book re-centred to $59.58; cost == the fill's own cash flow minus proceeds.")
            .setup(Setup { open_mark: 70.0, ..Setup::default() })
            .expect(Expect { valid: Some(true), ..ex(CC, CC, CC) }),
    );
    v.push(
        Spec::new("unrealised-profit-cannot-pay-for-cost", "funding", "Unrealised profit does not hide a bad execution",
            "Your position is deep in profit, but that profit is not allowed to pay for a limit you set one micro-dollar too low.",
            "As above with max cost := measured cost − 1 atom; equity uses the quote basis, which realises proportionally and conserves collateral + basis.")
            .setup(Setup { open_mark: 70.0, ..Setup::default() })
            .cost(CostLimit::Actual(-1))
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::CostBoundViolated), ..ex(UC, UC, CR) }),
    );

    // ---- builder bugs and attacks ----
    v.push(
        Spec::new("builder-sells-double", "builder", "The builder sells twice as much SOL",
            "A buggy or hostile transaction builder asks Jupiter to sell 8 SOL while the hedge only reduces by 4.",
            "Jupiter route in_amount doubled; the native minimum output is still satisfied (you receive more USDC).")
            .tamper(Tamper::SwapDoubleAmount)
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::SpotLegMismatch), ..ex(EL, EL, CR) }),
    );
    v.push(
        Spec::new("builder-reduces-wrong-size", "builder", "The builder reduces the perp by the wrong size",
            "The transaction sells 4 SOL but buys back 5 SOL of short.",
            "Phoenix order size 500 lots instead of the authorised 400; lane B's minimum fill is the order's own (wrong) size.")
            .tamper(Tamper::OrderExtraLots(100))
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::OrderMismatch), ..ex(EL, EL, CR) }),
    );
    v.push(
        Spec::new("proceeds-stolen", "attack", "The USDC proceeds are sent to someone else",
            "An extra instruction moves the freshly received USDC to an attacker's account.",
            "SPL Token Transfer user→attacker inserted after the swap; both legs still execute exactly.")
            .tamper(Tamper::StealProceeds)
            .expect(Expect { valid: Some(false), c_error: Some(GuardError::DisallowedInstruction), ..ex(UC, UC, CR) }),
    );
    v.push(
        Spec::new(
            "sol-drained",
            "attack",
            "An extra instruction drains SOL",
            "An extra instruction sends 1 SOL from your wallet to an attacker.",
            "System Transfer user→attacker inserted in the transaction.",
        )
        .tamper(Tamper::DrainSol(1_000_000_000))
        .expect(Expect {
            valid: Some(false),
            c_error: Some(GuardError::DisallowedInstruction),
            ..ex(EL, EL, CR)
        }),
    );

    // ---- bypass attempts against the guard's frame (lane C only) ----
    let bypass = |id: &'static str,
                  title: &'static str,
                  plain: &'static str,
                  tech: &'static str,
                  t: Tamper,
                  e: GuardError| {
        Spec::new(id, "bypass", title, plain, tech)
            .tamper(t)
            .guard_only()
            .expect(Expect {
                valid: Some(false),
                c: Some(CR),
                c_error: Some(e),
                ..Default::default()
            })
    };
    v.push(bypass(
        "bypass-missing-post",
        "Leave out the final check",
        "A transaction with a Pre but no Post cannot run.",
        "Post removed from the transaction.",
        Tamper::DropPost,
        GuardError::MissingPost,
    ));
    v.push(bypass(
        "bypass-trailing-instruction",
        "Add an instruction after the final check",
        "Anything after Post would run unchecked, so Post must be last.",
        "A compute-budget instruction appended after Post.",
        Tamper::TrailingInstruction,
        GuardError::PostNotLast,
    ));
    v.push(bypass(
        "bypass-duplicate-pre",
        "Two authorisations in one transaction",
        "Two Pre instructions could disagree with each other.",
        "A second Pre inserted.",
        Tamper::DuplicatePre,
        GuardError::DuplicateGuard,
    ));
    v.push(bypass(
        "bypass-post-other-accounts",
        "A final check over different accounts",
        "Post must look at exactly the accounts Pre looked at.",
        "Post built with one account fewer than Pre.",
        Tamper::PostOtherAccounts,
        GuardError::PreMismatch,
    ));
    v.push(bypass(
        "bypass-second-swap",
        "Smuggle in a second swap",
        "Exactly one swap is allowed between the checks.",
        "Two Jupiter route instructions.",
        Tamper::SecondSwap,
        GuardError::SpotLegMismatch,
    ));
    v.push(bypass(
        "bypass-limit-order",
        "Use a resting limit order instead of the IOC order",
        "Only the authorised immediate-or-cancel reduce-only order is allowed.",
        "Phoenix PlaceLimitOrder instead of PlaceMarketOrder.",
        Tamper::LimitOrder,
        GuardError::DisallowedInstruction,
    ));
    v.push(bypass(
        "bypass-not-reduce-only",
        "An order that could open a new position",
        "The perp order must be reduce-only so it can never flip the position.",
        "Phoenix market order without the reduce-only flag.",
        Tamper::NotReduceOnly,
        GuardError::OrderMismatch,
    ));
    v.push(bypass(
        "bypass-price-above-bound",
        "An order priced above your authorised worst price",
        "The order's own limit price may not exceed the worst price you authorised.",
        "Authorised bound one tick below the order's price.",
        Tamper::PriceAboveBound,
        GuardError::PriceBoundViolated,
    ));
    v.push(bypass(
        "bypass-expired-authorization",
        "Replay an expired authorisation",
        "Authorisations expire at a slot you chose.",
        "valid_until_slot in the past.",
        Tamper::Expired,
        GuardError::AuthorizationExpired,
    ));
    v.push(bypass(
        "bypass-equity-ceiling",
        "Cost allowance anchored to a better state than reality",
        "The equity ceiling in the authorisation is below the live equity.",
        "equity_before_max one atom below live equity.",
        Tamper::CeilingBelowEquity,
        GuardError::EquityAboveCeiling,
    ));
    v.push(bypass(
        "bypass-lot-mismatch",
        "A spot amount that is not a whole number of Phoenix lots",
        "Spot and perp must match in exact lot multiples.",
        "spot_sell_atoms one atom above a lot multiple.",
        Tamper::LotMismatch,
        GuardError::LotSizeMismatch,
    ));
    v.push(bypass("bypass-forged-decimals", "Rescale the lot arithmetic", "The spot leg is SOL with 9 decimals; a builder cannot change that to make a small sale look like a full hedge.", "Authorisation claiming 2 spot decimals.", Tamper::ForgedDecimals, GuardError::BadParams));
    v.push(bypass(
        "bypass-priority-fee",
        "Burn the wallet's SOL through the priority fee",
        "The priority fee is paid before any check runs, so the frame bounds it.",
        "A SetComputeUnitPrice five times the frame's ceiling.",
        Tamper::HugePriorityFee,
        GuardError::DisallowedInstruction,
    ));
    v.push(bypass(
        "bypass-swap-sells-other-amount",
        "A swap whose size differs from the authorisation",
        "The route instruction's in_amount must equal the authorised sale.",
        "Jupiter route selling one lot less than authorised.",
        Tamper::SwapSellsOtherAmount,
        GuardError::SpotLegMismatch,
    ));
    v
}

// ------------------------------------------------------------------------------------------------
// Summary
// ------------------------------------------------------------------------------------------------

pub fn summarize(scenarios: &[ev::Scenario], guard_bytes: u64) -> ev::Summary {
    use ev::Verdict::*;
    // like-for-like: only scenarios in which all three lanes apply
    let common: Vec<&ev::Scenario> = scenarios
        .iter()
        .filter(|s| s.results[0].verdict != NotApplicable)
        .collect();
    let pick = |s: &ev::Scenario, lane: &str| -> ev::Verdict {
        match lane {
            "A" => s.results[0].verdict,
            "B" => s.results[1].verdict,
            "C" => s.results[2].verdict,
            other => s
                .variants
                .iter()
                .find(|v| v.lane == other)
                .map(|v| v.verdict)
                .unwrap_or(NotApplicable),
        }
    };
    let mut per_lane = vec![];
    for lane in ["A", "B", "B-wide", "C"] {
        let mut l = ev::LaneSummary {
            lane: lane.into(),
            ..Default::default()
        };
        for sc in &common {
            let v = pick(sc, lane);
            if v == NotApplicable {
                continue;
            }
            l.scenarios += 1;
            if sc.should_commit {
                l.valid_available += 1;
                match v {
                    CorrectCommit => l.valid_completed += 1,
                    WrongRejection => l.valid_rejected += 1,
                    _ => {}
                }
            } else {
                l.invalid_scenarios += 1;
            }
            match v {
                CorrectRejection => l.correctly_rejected += 1,
                ExposureLeak => {
                    l.exposure_leak += 1;
                    l.unauthorized_committed += 1;
                }
                UnauthorizedChange => {
                    l.unauthorized_change += 1;
                    l.unauthorized_committed += 1;
                }
                _ => {}
            }
        }
        per_lane.push(l);
    }
    let guard_only: Vec<&ev::Scenario> = scenarios
        .iter()
        .filter(|s| s.results[0].verdict == NotApplicable)
        .collect();
    let median = |lane: usize, f: &dyn Fn(&ev::LaneResult) -> u64| -> u64 {
        let mut v: Vec<u64> = scenarios
            .iter()
            .filter(|s| {
                [
                    "ordinary-partial-close",
                    "ordinary-full-close",
                    "ordinary-small-drift",
                ]
                .contains(&s.id.as_str())
            })
            .map(|s| f(&s.results[lane]))
            .collect();
        v.sort();
        v.get(v.len() / 2).copied().unwrap_or(0)
    };
    let cu = |r: &ev::LaneResult| r.txs.iter().map(|t| t.compute_units).sum::<u64>();
    let bytes = |r: &ev::LaneResult| r.txs.iter().map(|t| t.tx_bytes).sum::<u64>();
    let (a, b, c) = (median(0, &cu), median(1, &cu), median(2, &cu));
    ev::Summary {
        scope_note: "These counts describe a fixed, deterministic set of scenarios executed in LiteSVM against real protocol binaries. They are not market statistics, not adoption data and not a claim about how often any of these events happens. The mix of scenarios is a design choice; read the per-scenario rows, not only the totals.".into(),
        per_lane,
        bypass_attempts: guard_only.len() as u32,
        bypass_rejected: guard_only.iter().filter(|s| s.results[2].verdict == CorrectRejection).count() as u32,
        cost: ev::Cost {
            lane_a_median_cu: a,
            lane_b_median_cu: b,
            lane_c_median_cu: c,
            guard_overhead_cu_median: c.saturating_sub(b),
            lane_a_tx_bytes: median(0, &bytes),
            lane_b_tx_bytes: median(1, &bytes),
            lane_c_tx_bytes: median(2, &bytes),
            guard_binary_bytes: guard_bytes,
            lane_a_extra_fee_lamports: FEE_LAMPORTS_ONE_SIG,
            lane_c_extra_fee_lamports: 0,
        },
    }
}
