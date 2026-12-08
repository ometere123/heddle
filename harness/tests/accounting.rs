//! Validation of the combined-cost accounting model (docs/ACCOUNTING.md) against the REAL Phoenix,
//! Ember and Hawkeye binaries running in LiteSVM.
//!
//!   A = W + C + Q + F        (USDC atoms)
//!   W  wallet USDC (canonical USDC mint, associated token account)
//!   C  Phoenix collateral (Hawkeye `view_margin.collateral_quote_lots`)
//!   Q  signed quote basis of the open position (Hawkeye `view_margin_for_asset.virtual_quote_lots`)
//!   F  unsettled funding (Hawkeye `view_margin_for_asset.unsettled_funding_quote_lots`)
//!
//! Every assertion compares A with an INDEPENDENT measurement: Phoenix's own matching-engine CPI
//! response (`num_quote_lots_in` = gross fill notional + taker fee) or a deposit amount. None of
//! the tests derives a price from Q, and none uses risk-discounted effective collateral.
use heddle_harness::world::*;
use phoenix_rise_ix::return_data::decode_matching_engine_cpi_response;
use phoenix_rise_litesvm_test::{FixtureOraclePriceUpdate, FixturePrice};

fn usd(p: f64) -> FixturePrice {
    FixturePrice {
        value: (p * 1000.0).round() as u64,
        expo: 3,
    }
}

/// Send a reduce-only buy of `lots` and return (A_before, A_after, order response).
fn reduce(
    w: &mut World,
    lots: u64,
) -> (
    Equity,
    Equity,
    phoenix_rise_ix::return_data::MatchingEngineCPIResponse,
) {
    let user = w.user.clone();
    let before = w.equity();
    let ix = w.reduce_only_buy(lots, w.mark_usd * 1.05, lots);
    let sent = w.ctx.try_send(vec![ix], &user).expect("reduce-only order");
    let rd = &sent.metadata.return_data;
    assert_eq!(
        rd.program_id.to_string(),
        heddle_ix::ids::PHOENIX_ETERNAL,
        "order return data comes from Phoenix"
    );
    let resp = decode_matching_engine_cpi_response(&rd.data).expect("matching-engine response");
    (before, w.equity(), resp)
}

#[test]
fn quote_lot_is_one_usdc_atom_and_ember_wraps_one_to_one_with_canonical_usdc() {
    let mut w = World::new(59.58, 10_000_000_000);
    let e0 = w.equity();
    assert_eq!(
        e0.collateral, 10_000_000_000,
        "collateral lots == deposited USDC atoms"
    );

    // price units: 1 quote lot = 1e-6 USDC  =>  mark ticks * tick size = USDC atoms per 0.01 SOL
    let user = w.user.clone();
    let a = w.ctx.position(&user, "SOL").expect("asset view");
    assert_eq!(
        a.mark_price_ticks * 100,
        (59.58f64 * 0.01 * 1e6).round() as u64
    );

    // a deposit through the REAL Ember with the CANONICAL USDC mint moves exactly the same atoms
    w.set_wallet_usdc(2_500_000);
    let vault = phoenix_rise_ix::constants::get_ember_vault_address().unwrap();
    let vault_before = w.token_amount_or_zero(&vault);
    let e1 = w.equity();
    w.deposit_collateral(1_234_567);
    let e2 = w.equity();
    assert_eq!(
        e2.wallet,
        2_500_000 - 1_234_567,
        "wallet USDC debited by exactly the deposit"
    );
    assert_eq!(
        e2.collateral,
        e1.collateral + 1_234_567,
        "collateral credited 1:1"
    );
    assert_eq!(
        e2.total, e1.total,
        "moving USDC between wallet and venue collateral does not change A"
    );
    assert_eq!(
        w.token_amount_or_zero(&vault),
        vault_before + 1_234_567,
        "Ember's vault holds the wrapped USDC"
    );
}

#[test]
fn equity_change_equals_the_perp_cash_flow_exactly_for_partial_and_full_close() {
    let mut w = World::new(59.58, 10_000_000_000);
    w.open_short(750);

    // opening: only the taker fee leaves C; Q rises by the sale notional; A falls by exactly the fee
    let flat = w.equity();
    assert_eq!(flat.base_lots, -750);
    assert!(flat.basis > 0, "a short carries positive quote basis");

    let (b1, a1, r1) = reduce(&mut w, 400);
    assert_eq!(r1.num_base_lots_out, 400);
    assert_eq!(
        b1.total - a1.total,
        r1.num_quote_lots_in as i64,
        "partial close: dA == -(notional + fee) to the atom"
    );
    assert_eq!(a1.base_lots, -350);

    let (b2, a2, r2) = reduce(&mut w, 350);
    assert_eq!(
        b2.total - a2.total,
        r2.num_quote_lots_in as i64,
        "full close: dA == -(notional + fee) to the atom"
    );

    // flat-position treatment: nothing lingers
    assert_eq!(a2.base_lots, 0);
    assert_eq!(a2.basis, 0, "no stale virtual quote on a flat position");
    assert_eq!(a2.funding, 0);
    let user = w.user.clone();
    assert_eq!(w.ctx.margin(&user).unwrap().position_count, 0);

    // the realised/unrealised split moves between C and Q but never changes C+Q+F beyond cash flows:
    // total fall over the whole unwind equals the sum of the two fills
    assert_eq!(
        flat.total - a2.total,
        (r1.num_quote_lots_in + r2.num_quote_lots_in) as i64
    );
}

/// Funding: skew the index away from the perp mark so a short either receives or pays funding,
/// let hours pass, then reduce. Settlement moves F into C; A must not move, and the cost of the
/// reduce must be exactly what it is with no funding at all.
fn funding_run(index_usd: Option<f64>) -> (Equity, Equity, u64) {
    let mut w = World::new(59.58, 10_000_000_000);
    w.open_short(750);
    if let Some(ix) = index_usd {
        for _ in 0..3 {
            w.ctx.update_oracle_prices(&[FixtureOraclePriceUpdate::new(
                "SOL",
                Some(usd(59.58)),
                usd(ix),
            )]);
            w.ctx.advance_time(3600).unwrap();
        }
        w.ctx.update_oracle_prices(&[FixtureOraclePriceUpdate::new(
            "SOL",
            Some(usd(59.58)),
            usd(ix),
        )]);
    }
    let (before, after, resp) = reduce(&mut w, 400);
    (before, after, resp.num_quote_lots_in)
}

#[test]
fn funding_settles_into_collateral_without_changing_equity_in_both_directions() {
    let (b0, a0, q0) = funding_run(None);
    let (b_recv, a_recv, q_recv) = funding_run(Some(56.60)); // index below mark: short is owed funding
    let (b_pay, a_pay, q_pay) = funding_run(Some(62.50)); // index above mark: short owes funding

    assert_eq!(b0.funding, 0);
    assert!(
        b_recv.funding > 0,
        "a short receives funding when perp trades rich to index: {}",
        b_recv.funding
    );
    assert!(
        b_pay.funding < 0,
        "a short pays funding when perp trades cheap to index: {}",
        b_pay.funding
    );

    // same book, same fill => identical cash flow, identical dA, whatever the accrued funding
    assert_eq!(q0, q_recv);
    assert_eq!(q0, q_pay);
    assert_eq!(b0.total - a0.total, q0 as i64);
    assert_eq!(
        b_recv.total - a_recv.total,
        q0 as i64,
        "positive funding does not mask or inflate cost"
    );
    assert_eq!(
        b_pay.total - a_pay.total,
        q0 as i64,
        "negative funding does not mask or inflate cost"
    );

    // settlement actually happened: unsettled funding is cleared into collateral on the touched position
    assert_eq!(a_recv.funding, 0);
    assert_eq!(a_pay.funding, 0);
    // and A_before already counted the accrued funding (so a settled gain is not "new profit")
    assert_eq!(b_recv.total, b0.total + b_recv.funding);
    assert_eq!(b_pay.total, b0.total + b_pay.funding);
}

#[test]
fn original_entry_price_does_not_change_the_unwind_cost() {
    // One short opened near $59.5, the other near $70 and then the book moved down to $59.58 (a
    // large unrealised gain). Realised P&L is not execution cost: in both worlds dA is exactly the
    // fill's cash flow, and the two worlds differ in dA only by the difference of their fills.
    let mut a = World::new(59.58, 10_000_000_000);
    a.open_short(750);
    let (ba, aa, ra) = reduce(&mut a, 400);

    let mut b = World::new(70.0, 10_000_000_000);
    b.open_short(750);
    b.ctx
        .set_mark_price("SOL", 59.58)
        .expect("re-centre the book");
    b.mark_usd = 59.58;
    let (bb, ab, rb) = reduce(&mut b, 400);

    assert!(
        bb.basis > ba.basis + 40_000_000,
        "the second short was opened ~$10/SOL higher: {} vs {}",
        bb.basis,
        ba.basis
    );
    assert_eq!(ba.total - aa.total, ra.num_quote_lots_in as i64);
    assert_eq!(
        bb.total - ab.total,
        rb.num_quote_lots_in as i64,
        "dA == fill cash flow, whatever the entry"
    );
}
