//! Smoke test: the real Phoenix binaries run, a short opens, and Hawkeye reports it.
use heddle_harness::world::*;

#[test]
fn world_builds_with_real_phoenix_and_hawkeye_reads_the_position() {
    let mut w = World::new(59.5, 10_000_000_000);
    assert_eq!(w.position_lots(), 0);
    w.open_short(750); // 7.50 SOL short
    assert_eq!(w.position_lots(), -750);
    println!(
        "SOL asset id = {}, user trader = {}",
        w.sol_asset_id,
        w.trader_pk()
    );
}
