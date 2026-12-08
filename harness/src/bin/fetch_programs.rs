//! Fetch the real deployed protocol binaries (READ-ONLY mainnet RPC) and write the lock file.
use heddle_harness::programs::*;

fn main() {
    std::fs::create_dir_all(cache_dir()).expect("create cache dir");
    let mut lock = Lock {
        note:
            "Deployed program-data fetched read-only from Solana mainnet (confirmed). Heddle never \
               ships these binaries; they are re-fetched and compared by SHA-256."
                .into(),
        fetched_unix: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
        entries: vec![],
    };
    let mut failed = false;
    for spec in SPECS {
        match fetch_one(spec) {
            Ok((elf, entry)) => {
                std::fs::write(so_path(spec.name), &elf).expect("write so");
                println!(
                    "{:<16} {} slot={} bytes={} sha256={}",
                    entry.name,
                    entry.program_id,
                    entry.last_deployed_slot,
                    entry.bytes,
                    entry.sha256
                );
                lock.entries.push(entry);
            }
            Err(e) => {
                eprintln!("FAILED {e}");
                failed = true;
            }
        }
    }
    if failed {
        std::process::exit(1);
    }
    // Only (re)write the lock when asked; otherwise report drift against the committed lock.
    if std::env::args().any(|a| a == "--write-lock") || read_lock().is_none() {
        std::fs::write(lock_path(), serde_json::to_vec_pretty(&lock).unwrap()).expect("write lock");
        println!("wrote {}", lock_path().display());
    } else {
        let drift = drift_report();
        if drift.is_empty() {
            println!("OK: all binaries match fixtures/programs.lock.json");
        } else {
            for d in drift {
                println!("DRIFT: {d}");
            }
        }
    }
}
