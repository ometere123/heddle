//! The two valid executions Heddle rejects when funding drifts after review are recovered by a
//! *refreshed authorisation*: same quantity, same minimum proceeds, same maximum cost, re-based on the
//! live account, approved again by the user. Real Jupiter / Whirlpool / Phoenix binaries in LiteSVM.
use heddle_harness::jupiter::Route;
use heddle_harness::scenarios::*;
use heddle_ix::GuardError;

fn refreshed(id: &str, expected_first: GuardError) {
    let route = Route::load();
    let spec = specs()
        .into_iter()
        .find(|s| s.id == id)
        .expect("scenario exists");
    let cache = Cache::new();
    let r = run_with_refreshed_authorisation(&spec, &route, &cache);
    assert_eq!(
        r.first_error,
        Some(expected_first),
        "{id}: the original authorisation is rejected for drift"
    );
    let second = r
        .second
        .as_ref()
        .expect("a refreshed authorisation was sent");
    assert_eq!(
        r.second_error, None,
        "{id}: the refreshed authorisation is not rejected"
    );
    assert!(
        second.sents.last().unwrap().1.ok,
        "{id}: the refreshed unwind commits"
    );
    let m = measure(second, &r.limits);
    assert!(m.exact, "{id}: exactly the authorised quantities moved");
    assert!(
        m.dw >= i128::from(r.limits.min_out),
        "{id}: minimum proceeds delivered"
    );
    assert!(
        m.cost <= r.limits.max_cost,
        "{id}: cost {} within the user's unchanged limit {}",
        m.cost,
        r.limits.max_cost
    );
    assert!(
        m.reviewed_ok,
        "{id}: the state matches what the user re-reviewed"
    );
}

#[test]
fn adverse_funding_drift_is_recovered_by_a_refreshed_authorisation() {
    refreshed(
        "funding-accrues-against-you-after-review",
        GuardError::CostBoundViolated,
    );
}

#[test]
fn favourable_funding_drift_is_recovered_by_a_refreshed_authorisation() {
    refreshed(
        "funding-accrues-in-your-favour-after-review",
        GuardError::EquityAboveCeiling,
    );
}
