//! Real protocol binaries, fetched read-only from Solana mainnet and pinned by SHA-256.
//!
//! Heddle never ships protocol binaries in git. `fetch_programs` downloads the *deployed*
//! program-data of every program the proofs execute, strips the upgradeable-loader header and
//! caches the ELF under `harness/.cache/programs/`. `fixtures/programs.lock.json` records which
//! deployed bytes the committed evidence was produced with (slot, size, SHA-256).
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use solana_commitment_config::CommitmentConfig;
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;

pub const BPF_LOADER_UPGRADEABLE: Pubkey =
    solana_pubkey::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
const PROGRAMDATA_HEADER_LEN: usize = 45; // u32 tag + u64 slot + Option<Pubkey>

pub struct Spec {
    pub name: &'static str,
    pub id: &'static str,
}

/// Every protocol program any proof executes. `heddle_guard` is ours and is built locally.
pub const SPECS: &[Spec] = &[
    Spec {
        name: "phoenix_eternal",
        id: "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih",
    },
    Spec {
        name: "phoenix_ember",
        id: "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy",
    },
    Spec {
        name: "phoenix_hawkeye",
        id: "RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj",
    },
    Spec {
        name: "phoenix_flight",
        id: "",
    }, // filled from phoenix_rise_ix constants at runtime
    Spec {
        name: "phoenix_flicker",
        id: "",
    },
    Spec {
        name: "jupiter_v6",
        id: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    },
    Spec {
        name: "orca_whirlpool",
        id: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
    },
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LockEntry {
    pub name: String,
    pub program_id: String,
    pub programdata_address: String,
    pub last_deployed_slot: u64,
    pub bytes: usize,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Lock {
    pub note: String,
    pub fetched_unix: u64,
    pub entries: Vec<LockEntry>,
}

pub fn program_id_for(spec: &Spec) -> Pubkey {
    match spec.name {
        "phoenix_flight" => phoenix_rise_ix::flight::FLIGHT_PROGRAM_ID,
        "phoenix_flicker" => phoenix_rise_ix::twap::FLICKER_PROGRAM_ID,
        _ => spec.id.parse().expect("valid program id"),
    }
}

pub fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}
pub fn cache_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join(".cache/programs")
}
pub fn lock_path() -> PathBuf {
    repo_root().join("fixtures/programs.lock.json")
}
pub fn so_path(name: &str) -> PathBuf {
    cache_dir().join(format!("{name}.so"))
}

/// Mainnet RPC used for READ-ONLY fetches. Keys come from the environment and are never logged.
pub fn mainnet_rpc_urls() -> Vec<String> {
    let mut urls = Vec::new();
    if let Ok(u) = std::env::var("HEDDLE_MAINNET_RPC_URL") {
        urls.push(u);
    }
    if let Ok(k) = std::env::var("HELIUS_API_KEY") {
        if !k.is_empty() {
            urls.push(format!("https://mainnet.helius-rpc.com/?api-key={k}"));
        }
    }
    if let Ok(k) = std::env::var("ORBITFLARE_API_KEY") {
        if !k.is_empty() {
            urls.push(format!("https://mainnet.rpc.orbitflare.com?api_key={k}"));
        }
    }
    urls.push("https://api.mainnet-beta.solana.com".to_string());
    urls
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Fetch one program's deployed ELF (read-only). Tries each configured RPC in order.
pub fn fetch_one(spec: &Spec) -> Result<(Vec<u8>, LockEntry), String> {
    let id = program_id_for(spec);
    let pd = Pubkey::find_program_address(&[id.as_ref()], &BPF_LOADER_UPGRADEABLE).0;
    let mut last_err = String::new();
    for url in mainnet_rpc_urls() {
        let client = RpcClient::new_with_commitment(url, CommitmentConfig::confirmed());
        for attempt in 0..4u64 {
            match client.get_account(&pd) {
                Ok(acc) if acc.data.len() > PROGRAMDATA_HEADER_LEN => {
                    let slot = u64::from_le_bytes(acc.data[4..12].try_into().unwrap());
                    // Exactly the bytes after the upgradeable-loader header, as the Rise harness
                    // loads them (trailing zeros can be part of the ELF; never trim).
                    let elf = acc.data[PROGRAMDATA_HEADER_LEN..].to_vec();
                    let entry = LockEntry {
                        name: spec.name.to_string(),
                        program_id: id.to_string(),
                        programdata_address: pd.to_string(),
                        last_deployed_slot: slot,
                        bytes: elf.len(),
                        sha256: sha256_hex(&elf),
                    };
                    return Ok((elf, entry));
                }
                Ok(_) => last_err = format!("{}: programdata too small", spec.name),
                Err(e) => {
                    last_err = format!("{}: {e}", spec.name);
                    std::thread::sleep(std::time::Duration::from_millis(800 * (attempt + 1)));
                }
            }
        }
    }
    Err(last_err)
}

pub fn read_lock() -> Option<Lock> {
    serde_json::from_slice(&std::fs::read(lock_path()).ok()?).ok()
}

/// Path to a cached ELF. Panics with an actionable message when it is missing.
pub fn require_so(name: &str) -> PathBuf {
    let p = so_path(name);
    assert!(
        p.exists(),
        "missing {} — run `cargo run --release --bin fetch_programs` in harness/ (read-only mainnet RPC)",
        p.display()
    );
    p
}

/// Compare cached binaries with the lock; returns human-readable drift notes (empty = identical).
pub fn drift_report() -> Vec<String> {
    let Some(lock) = read_lock() else {
        return vec!["fixtures/programs.lock.json missing".into()];
    };
    let mut notes = Vec::new();
    for e in &lock.entries {
        match std::fs::read(so_path(&e.name)) {
            Ok(b) => {
                let h = sha256_hex(&b);
                if h != e.sha256 {
                    notes.push(format!(
                        "{}: cached sha256 {} != locked {} (program upgraded on mainnet since the lock?)",
                        e.name, h, e.sha256
                    ));
                }
            }
            Err(_) => notes.push(format!("{}: not cached", e.name)),
        }
    }
    notes
}
