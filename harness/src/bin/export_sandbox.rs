//! Exports the Node-LiteSVM sandbox: `sandbox/world.json`, `sandbox/conditions/*.json`, `sandbox/golden.json`.
//!
//!   cd harness && cargo run --release --bin export_sandbox [-- <output dir>]
//!
//! Format: docs/SANDBOX.md. Every number in golden.json was measured by executing the real protocol
//! binaries in LiteSVM through the harness.
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use heddle_harness::jupiter::Route;
use heddle_harness::programs::repo_root;
use heddle_harness::sandbox::*;
use heddle_harness::scenarios::{self as sc, Setup};
use serde_json::{Value, json};

fn write(p: &std::path::Path, v: &Value) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, serde_json::to_vec(v).unwrap()).unwrap();
    eprintln!(
        "wrote {} ({} bytes)",
        p.display(),
        std::fs::metadata(p).unwrap().len()
    );
}

fn main() {
    let out: PathBuf = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| repo_root().join("sandbox"));
    let route = Route::load();
    let ex = export_world(&route);
    write(&out.join("world.json"), &ex.world);

    // conditions: diffs against the base world (determinism of the base build is asserted)
    let base_w = sc::build_world(&route, &Setup::default());
    let base = state_accounts(&base_w.ctx.svm);
    let base_clock = base_w.ctx.svm.get_sysvar::<solana_clock::Clock>();
    let conds = conditions();
    for c in &conds {
        let j = export_condition(&route, &base, &base_clock, c);
        if c.id == "none" {
            assert!(
                j["accounts"].as_array().unwrap().is_empty() && j["clock"].is_null(),
                "base build is deterministic"
            );
        }
        eprintln!(
            "condition {:<22} {} changed accounts, clock {}",
            c.id,
            j["accounts"].as_array().unwrap().len(),
            if j["clock"].is_null() {
                "unchanged"
            } else {
                "CHANGED"
            }
        );
        write(&out.join("conditions").join(format!("{}.json", c.id)), &j);
    }
    drop(base_w);

    // golden
    let mut jobs = vec![];
    for q in &ex.quotes {
        for (ci, _) in conds.iter().enumerate() {
            for (ls, _) in LIMIT_SETS {
                jobs.push((*q, ci, ls));
            }
        }
    }
    eprintln!("measuring {} golden cases ...", jobs.len());
    let next = AtomicUsize::new(0);
    let results: Mutex<Vec<(usize, Value)>> = Mutex::new(vec![]);
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    let Some((q, ci, ls)) = jobs.get(i) else {
                        break;
                    };
                    let v = golden_case(&route, &ex.review, q, &conds[*ci], *ls);
                    results.lock().unwrap().push((i, v));
                }
            });
        }
    });
    let mut r = results.into_inner().unwrap();
    r.sort_by_key(|(i, _)| *i);
    let cases: Vec<Value> = r.into_iter().map(|(_, v)| v).collect();
    let golden = json!({
        "format": "heddle-sandbox-golden/1",
        "provenance": "litesvm-local; measured by the Rust harness (SdkLocalnetContext + Hawkeye views) on the real mainnet protocol binaries",
        "review": ex.world["review"], "quotes": ex.world["quotes"],
        "notes": "before = state at landing (after the condition, before the transaction); reviewed = state when the authorisation was built; equityA = W + C + Q + F (docs/ACCOUNTING.md). Rejected transactions leave state unchanged except that LiteSVM charges the fee only on success.",
        "cases": cases,
    });
    write(&out.join("golden.json"), &golden);
}
