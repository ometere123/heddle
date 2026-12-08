//! End-to-end: real Jupiter v6 + Orca Whirlpool route and real Phoenix perps, guarded by Heddle.
use heddle_harness::jupiter::Route;
use heddle_harness::world::*;
use solana_instruction::Instruction;

fn compute_budget_limit(units: u32) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(&units.to_le_bytes());
    Instruction {
        program_id: pk("ComputeBudget111111111111111111111111111111"),
        accounts: vec![],
        data,
    }
}

#[test]
fn heddle_unwind_commits_with_real_jupiter_and_real_phoenix() {
    let route = Route::load();
    let mut w = World::new(59.58, 10_000_000_000);
    w.open_short(750); // 7.50 SOL short
    route.install(&mut w);
    w.ctx
        .refresh_all_prices()
        .expect("refresh oracle prices after clock move");
    assert_eq!(
        route.taker,
        w.user_pk(),
        "fixture taker == deterministic user"
    );
    w.set_wallet_lamports(10_000_000_000); // 10 SOL spot

    let lots = route.in_amount / ATOMS_PER_LOT; // 400 lots = 4 SOL
    let order = w.reduce_only_buy(lots, 59.58 * 1.05, 1);
    let params = w.unwind_params(
        lots,
        route.out_threshold,
        50,
        order_price_ticks(&order),
        5_000_000,
    );

    let mut ixs = vec![compute_budget_limit(1_000_000), w.pre_ix(&params)];
    ixs.extend(route.setup.clone());
    ixs.push(route.swap.clone());
    ixs.extend(route.cleanup.clone());
    ixs.push(order);
    ixs.push(w.post_ix());

    let mut alts = route.alts.clone();
    alts.push(w.install_heddle_alt(&ixs));
    let sent = w.send_v0(&ixs, &alts);
    println!(
        "ok={} cu={} bytes={} err={:?}",
        sent.ok, sent.compute_units, sent.tx_bytes, sent.error
    );
    for l in &sent.logs {
        println!("  {l}");
    }
    assert!(
        sent.ok,
        "expected the authorized unwind to commit: {:?} {:?}",
        sent.error, sent.guard_error
    );
    assert_eq!(w.position_lots(), -350);
    let (pre, post) = (
        sent.pre_record().expect("pre record"),
        sent.receipt().expect("receipt"),
    );
    println!(
        "equity before={} after={} cost={}",
        pre.equity,
        post.equity_after,
        pre.equity - post.equity_after
    );
}
