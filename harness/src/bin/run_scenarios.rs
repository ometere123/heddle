//! Regenerates `evidence/evidence.json` (+ per-transaction logs and golden vectors) by executing the
//! whole A/B/C scenario suite in LiteSVM against the real protocol binaries.
//!
//!   cd harness && cargo run --bin run_scenarios [-- <output dir>]
//!
//! Nothing here is hand-written: every record comes from a transaction that was actually executed.
use std::path::PathBuf;
use std::process::Command;

use heddle_harness::evidence as ev;
use heddle_harness::jupiter::Route;
use heddle_harness::programs::{self, repo_root, sha256_hex};
use heddle_harness::scenarios::{self, HEADROOM, Setup};
use heddle_harness::world::{ATOMS_PER_LOT, guard_so};
use heddle_ix::{GuardError, IX_PRE};

fn git(args: &[&str]) -> String {
    Command::new("git")
        .args(args)
        .current_dir(repo_root())
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

fn main() {
    let out: PathBuf = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| repo_root().join("evidence"));
    let logs = out.join("logs");
    if logs.exists() {
        std::fs::remove_dir_all(&logs).expect("clear old logs");
    }
    std::fs::create_dir_all(&out).expect("output dir");

    let route = Route::load();
    let specs = scenarios::specs();
    eprintln!("running {} scenarios (3 lanes + B-wide) ...", specs.len());
    let started = std::time::Instant::now();
    let ran = scenarios::run_all(&specs, &route, Some(&out), 3);
    eprintln!("done in {:.0}s", started.elapsed().as_secs_f64());
    let scenarios: Vec<ev::Scenario> = ran.iter().map(|r| r.scenario.clone()).collect();

    // ---- provenance ----
    let guard_bytes = std::fs::read(guard_so()).expect("guard binary");
    let guard_sha = sha256_hex(&guard_bytes);
    let mut programs_ref: Vec<ev::ProgramRef> = programs::read_lock()
        .expect("fixtures/programs.lock.json")
        .entries
        .iter()
        .map(|e| ev::ProgramRef {
            name: e.name.clone(),
            address: e.program_id.clone(),
            sha256: e.sha256.clone(),
            bytes: e.bytes as u64,
            source: "mainnet-readonly-data".into(),
        })
        .collect();
    programs_ref.push(ev::ProgramRef {
        name: "heddle_guard".into(),
        address: heddle_ix::ids::GUARD.into(),
        sha256: guard_sha.clone(),
        bytes: guard_bytes.len() as u64,
        source: "heddle-build".into(),
    });
    let drift = programs::drift_report();
    assert!(
        drift.is_empty(),
        "cached protocol binaries differ from fixtures/programs.lock.json: {drift:?}"
    );

    // ---- setup block (the pristine quote) ----
    let quote = scenarios::measure_quote(&route, &Setup::default(), 400);
    let w = scenarios::build_world(&route, &Setup::default());
    let dirty = !Command::new("git")
        .args([
            "diff", "--quiet", "HEAD", "--", "harness", "programs", "crates", "fixtures",
        ])
        .current_dir(repo_root())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    let head = git(&["rev-parse", "HEAD"]);
    let bundle = ev::Bundle {
        schema: ev::SCHEMA.into(),
        dev_fixture: false,
        generated_by: ev::GeneratedBy {
            command: "cd harness && cargo run --bin run_scenarios".into(),
            heddle_commit: if dirty { format!("{head}+dirty") } else { head },
            litesvm: "0.16.0".into(),
            phoenix_rise: "0.17.0".into(),
            guard_program_id: heddle_ix::ids::GUARD.into(),
            guard_sha256: guard_sha,
            guard_bytes: guard_bytes.len() as u64,
        },
        provenance: ev::Provenance {
            runtime: "litesvm-local".into(),
            statement: "Every record was produced by executing the deployed mainnet binaries of Jupiter v6, Orca Whirlpool, Phoenix (Eternal, Ember, Hawkeye) and Heddle's own guard inside LiteSVM, against a read-only snapshot of mainnet account state. Nothing was sent to any network and no funds are involved. Sandbox perturbations (a shifted pool price, a thinner book, an extra position) are explicit events applied after the quote.".into(),
            programs: programs_ref,
            jupiter: ev::JupiterRef {
                endpoint: "GET https://api.jup.ag/swap/v2/build (keyless, read-only quote)".into(),
                snapshot_slot: route.snapshot_slot,
                snapshot_unix_time: route.snapshot_time,
                route: route.route_labels.join(" + "),
                routes: vec![ev::JupiterRoute {
                    id: "sol-4".into(),
                    in_atoms: route.in_amount.to_string(),
                    quoted_out_atoms: route.out_quoted.to_string(),
                    min_out_atoms: route.out_threshold.to_string(),
                }],
            },
        },
        setup: ev::Setup {
            asset: "SOL".into(),
            asset_id: w.sol_asset_id,
            atoms_per_lot: ATOMS_PER_LOT.to_string(),
            mark_price_usd: "59.58".into(),
            initial: scenarios::portfolio(&quote.review),
            options: vec![
                ev::UnwindOption {
                    id: "reduce-400".into(),
                    label: "Reduce 4 SOL of a 7.5 SOL hedge".into(),
                    sell_atoms: (400 * ATOMS_PER_LOT).to_string(),
                    reduce_lots: "400".into(),
                    quote_min_out_atoms: (quote.out0 - HEADROOM as u64).to_string(),
                },
                ev::UnwindOption {
                    id: "close-full".into(),
                    label: "Close a matched 4 SOL hedge completely".into(),
                    sell_atoms: (400 * ATOMS_PER_LOT).to_string(),
                    reduce_lots: "400".into(),
                    quote_min_out_atoms: (quote.out0 - HEADROOM as u64).to_string(),
                },
            ],
            quote: ev::QuoteRecord {
                usdc_out_atoms: quote.out0.to_string(),
                cost_atoms: quote.cost0.to_string(),
                perp_cash_flow_atoms: quote.cash0.to_string(),
                headroom_atoms: HEADROOM.to_string(),
                last_fill_tick: quote.last_tick,
            },
        },
        lanes: vec![
            ev::Lane {
                id: "A".into(),
                name: "Separate transactions".into(),
                blurb: "Swap in one transaction, reduce-only perp order in the next. Each succeeds or fails alone, so a failure in the second leaves you with the first.".into(),
            },
            ev::Lane {
                id: "B".into(),
                name: "Careful atomic transaction".into(),
                blurb: "Both legs in one transaction with exact amounts, a full-size minimum fill on the perp order and quote-aware per-leg limits. The best you can build without a portfolio-level check.".into(),
            },
            ev::Lane {
                id: "C".into(),
                name: "Heddle".into(),
                blurb: "The same legs, wrapped by a guard that checks the five things you approved against on-chain state: exact position changes, remaining exposure, minimum USDC received, worst price and maximum combined cost.".into(),
            },
        ],
        constraint_catalog: ev::constraint_catalog(),
        summary: scenarios::summarize(&scenarios, guard_bytes.len() as u64),
        scenarios,
    };
    std::fs::write(
        out.join("evidence.json"),
        serde_json::to_vec_pretty(&bundle).unwrap(),
    )
    .expect("write evidence.json");

    // ---- golden vectors for the TypeScript client ----
    let mut w = scenarios::build_world(&route, &Setup::default());
    let p = w.unwind_params(
        400,
        quote.out0 - HEADROOM as u64,
        50,
        quote.last_tick + 6,
        quote.cost0 + HEADROOM,
    );
    let sample = |name: &str, p: &heddle_ix::Params| {
        let enc = p.encode();
        let mut ix = vec![IX_PRE];
        ix.extend_from_slice(&enc);
        serde_json::json!({
            "name": name,
            "hex": hex::encode(enc),
            "instruction_data_hex": hex::encode(ix),
            "fields": {
                "version": p.version, "op": p.op, "spot_mode": p.spot_mode, "spot_decimals": p.spot_decimals,
                "asset_id": p.asset_id, "gti_count": p.gti_count, "atb_count": p.atb_count, "max_basis_bps": p.max_basis_bps,
                "nonce": p.nonce.to_string(), "valid_until_slot": p.valid_until_slot.to_string(),
                "expected_spot_before": p.expected_spot_before.to_string(), "expected_perp_before": p.expected_perp_before.to_string(),
                "expected_quote_before": p.expected_quote_before.to_string(), "spot_sell_atoms": p.spot_sell_atoms.to_string(),
                "perp_reduce_lots": p.perp_reduce_lots.to_string(), "quote_min_out_atoms": p.quote_min_out_atoms.to_string(),
                "perp_price_limit_ticks": p.perp_price_limit_ticks.to_string(),
                "spot_mint": bs58_hex(&p.spot_mint), "quote_mint": bs58_hex(&p.quote_mint),
                "equity_before_max_atoms": p.equity_before_max_atoms.to_string(), "equity_after_min_atoms": p.equity_after_min_atoms.to_string(),
            }
        })
    };
    let mut extreme = p;
    extreme.nonce = u64::MAX;
    extreme.valid_until_slot = u64::MAX;
    extreme.expected_spot_before = u64::MAX;
    extreme.expected_perp_before = i64::MIN;
    extreme.spot_sell_atoms = u64::MAX;
    extreme.equity_before_max_atoms = i64::MAX;
    extreme.equity_after_min_atoms = i64::MIN;
    let c_of = |id: &str| {
        bundle
            .scenarios
            .iter()
            .find(|s| s.id == id)
            .map(|s| &s.results[2])
            .expect("scenario")
    };
    let ordinary = c_of("ordinary-partial-close");
    let golden = serde_json::json!({
        "schema": "heddle.golden/1",
        "note": "Authoritative encodings produced by the Rust `heddle-ix` crate (the on-chain wire format). The TypeScript client must reproduce every `hex` byte for byte. Params vector 1 is the authorisation used by the 'ordinary-partial-close' lane C run; vector 2 is a synthetic extreme-value case.",
        "guard_program_id": heddle_ix::ids::GUARD,
        "params_version": heddle_ix::PARAMS_VERSION,
        "params_len": heddle_ix::PARAMS_LEN,
        "params": [sample("ordinary-partial-close (real run)", &p), sample("extreme values (synthetic)", &extreme)],
        "receipt_len": heddle_ix::RECEIPT_LEN,
        "receipts": [{ "name": "ordinary-partial-close (real run)", "record": ordinary.receipt }],
        "pre_record_len": heddle_ix::PRE_RECORD_LEN,
        "pre_records": [{ "name": "ordinary-partial-close (real run)", "record": ordinary.pre_record }],
        "errors": (6000..=6030u32).filter_map(|c| GuardError::from_code(c).map(|e| serde_json::json!({"code": c, "name": e.name()}))).collect::<Vec<_>>(),
        "equity_formula": "A = wallet_usdc + collateral_quote_lots + virtual_quote_lots + unsettled_funding_quote_lots (USDC atoms); cost = A_before - A_after",
    });
    std::fs::write(
        out.join("golden-vectors.json"),
        serde_json::to_vec_pretty(&golden).unwrap(),
    )
    .expect("write golden");

    println!(
        "wrote {} ({} scenarios) and golden-vectors.json",
        out.join("evidence.json").display(),
        bundle.scenarios.len()
    );
    for l in &bundle.summary.per_lane {
        println!(
            "{:<7} scenarios={} valid_completed={}/{} valid_rejected={} unauthorized_committed={} (leaks {}, changes {}) correctly_rejected={}",
            l.lane,
            l.scenarios,
            l.valid_completed,
            l.valid_available,
            l.valid_rejected,
            l.unauthorized_committed,
            l.exposure_leak,
            l.unauthorized_change,
            l.correctly_rejected
        );
    }
    println!(
        "bypass attempts rejected by the guard: {}/{}",
        bundle.summary.bypass_rejected, bundle.summary.bypass_attempts
    );
}

fn bs58_hex(b: &[u8; 32]) -> String {
    solana_pubkey::Pubkey::new_from_array(*b).to_string()
}
