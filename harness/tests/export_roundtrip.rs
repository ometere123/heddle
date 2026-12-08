//! Proves `sandbox/*.json` is complete: a FRESH LiteSVM loaded only from the exported files plus the
//! cached program binaries reproduces the harness's measured results (golden.json).
//! Run `cargo run --release --bin export_sandbox` first. `HEDDLE_FULL_REPLAY=1` replays all cases.
use heddle_harness::programs::repo_root;
use heddle_harness::sandbox::*;
use serde_json::Value;

fn read(p: std::path::PathBuf) -> Value {
    serde_json::from_slice(
        &std::fs::read(&p)
            .unwrap_or_else(|_| panic!("missing {} — run export_sandbox", p.display())),
    )
    .unwrap()
}

fn check(world: &Value, golden: &Value, id: &str) {
    let case = golden["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == id)
        .unwrap_or_else(|| panic!("case {id}"));
    let cond = read(
        repo_root()
            .join("sandbox/conditions")
            .join(format!("{}.json", case["condition"].as_str().unwrap())),
    );
    let ls = LIMIT_SETS
        .iter()
        .find(|(_, n)| *n == case["limitSet"].as_str().unwrap())
        .unwrap()
        .0;
    let lots = case["lots"].as_u64().unwrap();
    let mut r = Replay::load(world, &cond);
    let (_, got) = r.run(lots, ls);
    assert_eq!(
        core_view(&got),
        core_view(case),
        "case {id}: replay != golden"
    );
    // perp / equity only the harness can read (Hawkeye views): cross-check through the guard's own records
    let (o, a, b) = (&got["outcome"], &case["after"], &case["before"]);
    if let Some(rc) = o["receipt"].as_object() {
        assert_eq!(rc["perpAfterLots"], a["perpLots"], "{id}: receipt perp");
        assert_eq!(rc["equityAfter"], a["equityA"], "{id}: receipt equity");
    }
    if let Some(p) = o["preRecord"].as_object() {
        assert_eq!(p["perpLots"], b["perpLots"], "{id}: pre perp");
        assert_eq!(p["equity"], b["equityA"], "{id}: pre equity");
    }
}

#[test]
fn replay_matches_golden() {
    let world = read(repo_root().join("sandbox/world.json"));
    let golden = read(repo_root().join("sandbox/golden.json"));
    // a valid 400-lot unwind and a rejected one (tight max cost), plus a 200-lot patched route
    check(&world, &golden, "400-none-generous");
    check(&world, &golden, "400-none-tight_max_cost");
    check(&world, &golden, "200-thin-book-generous");
    let ok = golden["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "400-none-generous")
        .unwrap();
    assert_eq!(
        ok["outcome"]["ok"], true,
        "the generous unquoted-market unwind commits"
    );
    let bad = golden["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "400-none-tight_max_cost")
        .unwrap();
    assert_eq!(bad["outcome"]["guardError"], "CostBoundViolated");
    if std::env::var("HEDDLE_FULL_REPLAY").is_ok() {
        for c in golden["cases"].as_array().unwrap() {
            check(&world, &golden, c["id"].as_str().unwrap());
        }
    }
}
