//! The full comparative suite (A / B / C): every scenario's measured verdicts must equal the
//! expectation written next to the scenario, for every lane. Nothing is hand-set: `run_all` executes
//! the real Jupiter v6, Whirlpool and Phoenix binaries in LiteSVM and classifies the measured result.
use heddle_harness::evidence::Verdict;
use heddle_harness::jupiter::Route;
use heddle_harness::scenarios::*;

fn v(x: Verdict) -> &'static str {
    match x {
        Verdict::CorrectCommit => "correct_commit",
        Verdict::CorrectRejection => "correct_rejection",
        Verdict::WrongRejection => "WRONG_REJECTION",
        Verdict::ExposureLeak => "EXPOSURE_LEAK",
        Verdict::UnauthorizedChange => "UNAUTHORIZED_CHANGE",
        Verdict::NotApplicable => "n/a",
    }
}

#[test]
fn every_scenario_matches_its_expectation_in_every_lane() {
    let route = Route::load();
    let specs = specs();
    let ran = run_all(&specs, &route, None, 3);
    let mut failures = vec![];
    println!("{:<46} {:>5} | {:<19} {:<19} {:<19} | {:<19} | guard error", "scenario", "valid", "A", "B", "C", "B-wide");
    for (spec, r) in specs.iter().zip(&ran) {
        println!(
            "{:<46} {:>5} | {:<19} {:<19} {:<19} | {:<19} | {:?}",
            spec.id,
            r.valid,
            v(r.verdicts[0]),
            v(r.verdicts[1]),
            v(r.verdicts[2]),
            r.b_wide.map(v).unwrap_or(""),
            r.c_error
        );
        let e = &spec.expect;
        let mut check = |what: &str, want: Option<Verdict>, got: Verdict| {
            if let Some(w) = want {
                if w != got {
                    failures.push(format!("{}: lane {what} expected {:?} got {:?}", spec.id, w, got));
                }
            }
        };
        check("A", e.a, r.verdicts[0]);
        check("B", e.b, r.verdicts[1]);
        check("C", e.c, r.verdicts[2]);
        if let (Some(w), Some(g)) = (e.b_wide, r.b_wide) {
            check("B-wide", Some(w), g);
        }
        if let Some(want) = e.valid {
            if want != r.valid {
                failures.push(format!("{}: valid execution exists expected {want} got {}", spec.id, r.valid));
            }
        }
        if e.c_error.is_some() && e.c_error != r.c_error {
            failures.push(format!("{}: guard error expected {:?} got {:?}", spec.id, e.c_error, r.c_error));
        }
    }
    let summary = summarize(&ran.iter().map(|r| r.scenario.clone()).collect::<Vec<_>>(), 0);
    for l in &summary.per_lane {
        println!("{:?}", l);
    }
    println!("bypass {}/{}", summary.bypass_rejected, summary.bypass_attempts);
    println!("{:?}", summary.cost);
    assert!(failures.is_empty(), "scenario expectations violated:\n{}", failures.join("\n"));
}
