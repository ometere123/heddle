//! Capture one REAL Jupiter route (Swap v2 `/build`, keyless) plus the mainnet account state it
//! touches (READ-ONLY RPC), so the exact route can be replayed deterministically in LiteSVM.
//!
//! usage: fetch_jupiter [sell_lamports] [out_path]
use std::collections::BTreeSet;
use std::process::Command;

use base64::Engine;
use heddle_harness::programs::mainnet_rpc_urls;
use serde_json::{Value, json};
use solana_commitment_config::CommitmentConfig;
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_signer::Signer;

const WSOL: &str = "So11111111111111111111111111111111111111112";
const USDC: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

fn main() {
    let sell: u64 = std::env::args()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(4_000_000_000);
    let out = std::env::args().nth(2).unwrap_or_else(|| {
        format!(
            "{}/fixtures/jupiter-route.json",
            env!("CARGO_MANIFEST_DIR").trim_end_matches("/harness")
        )
    });

    // The taker is the deterministic localnet user "alice" (see world.rs).
    let taker = Keypair::new_from_array(phoenix_rise_litesvm_test::sdk_localnet_seed_bytes(
        "rise-configurable-localnet-v1",
        "actor:alice",
    ))
    .pubkey();

    let url = format!(
        "https://api.jup.ag/swap/v2/build?inputMint={WSOL}&outputMint={USDC}&amount={sell}&taker={taker}&slippageBps=50&dexes=Whirlpool&maxAccounts=30"
    );
    let body = curl(&url);
    let route: Value = serde_json::from_str(&body)
        .unwrap_or_else(|e| panic!("jupiter json: {e}: {}", &body[..body.len().min(300)]));
    assert!(
        route["swapInstruction"].is_object(),
        "no swapInstruction: {}",
        &body[..body.len().min(400)]
    );

    // Every account the route touches (setup + swap + cleanup), minus the user's own not-yet-created ones.
    let mut keys: BTreeSet<String> = BTreeSet::new();
    let mut ixs: Vec<&Value> = vec![];
    for k in ["setupInstructions"] {
        for i in route[k].as_array().cloned().unwrap_or_default().iter() {
            ixs.push(Box::leak(Box::new(i.clone())));
        }
    }
    ixs.push(&route["swapInstruction"]);
    if route["cleanupInstruction"].is_object() {
        ixs.push(&route["cleanupInstruction"]);
    }
    for ix in &ixs {
        keys.insert(ix["programId"].as_str().unwrap().to_string());
        for a in ix["accounts"].as_array().unwrap() {
            keys.insert(a["pubkey"].as_str().unwrap().to_string());
        }
    }
    let alts: Vec<String> = route["addressesByLookupTableAddress"]
        .as_object()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default();
    keys.extend(alts.iter().cloned());

    let urls = mainnet_rpc_urls();
    let client = RpcClient::new_with_commitment(urls[0].clone(), CommitmentConfig::confirmed());
    let list: Vec<Pubkey> = keys.iter().map(|k| k.parse().unwrap()).collect();
    let mut accounts = vec![];
    let mut slot = 0u64;
    for chunk in list.chunks(100) {
        let resp = client
            .get_multiple_accounts_with_commitment(chunk, CommitmentConfig::confirmed())
            .expect("getMultipleAccounts");
        slot = resp.context.slot;
        for (k, a) in chunk.iter().zip(resp.value) {
            if let Some(a) = a {
                accounts.push(json!({
                    "pubkey": k.to_string(),
                    "lamports": a.lamports,
                    "owner": a.owner.to_string(),
                    "executable": a.executable,
                    "rent_epoch": a.rent_epoch,
                    "data_b64": base64::engine::general_purpose::STANDARD.encode(&a.data),
                }));
            }
        }
    }
    let block_time = client.get_block_time(slot).ok();

    let fixture = json!({
        "provenance": {
            "label": "mainnet-readonly-data",
            "route_source": "GET https://api.jup.ag/swap/v2/build (keyless)",
            "request": { "inputMint": WSOL, "outputMint": USDC, "amount": sell.to_string(), "taker": taker.to_string(), "slippageBps": 50, "dexes": "Whirlpool", "maxAccounts": 30 },
            "snapshot_slot": slot,
            "snapshot_block_time": block_time,
            "note": "Instructions are Jupiter's own output; account state is a read-only mainnet snapshot taken right after the quote. Nothing here was signed or sent to mainnet."
        },
        "taker": taker.to_string(),
        "in_amount": route["inAmount"],
        "out_amount_quoted": route["outAmount"],
        "other_amount_threshold": route["otherAmountThreshold"],
        "route_plan": route["routePlan"],
        "compute_budget_instructions": route["computeBudgetInstructions"],
        "setup_instructions": route["setupInstructions"],
        "swap_instruction": route["swapInstruction"],
        "cleanup_instruction": route["cleanupInstruction"],
        "address_lookup_tables": route["addressesByLookupTableAddress"],
        "accounts": accounts,
    });
    std::fs::write(&out, serde_json::to_vec_pretty(&fixture).unwrap()).expect("write fixture");
    println!(
        "wrote {out}: {} accounts, {} ALTs, slot {slot}, quote {} -> {} (threshold {})",
        fixture["accounts"].as_array().unwrap().len(),
        alts.len(),
        route["inAmount"],
        route["outAmount"],
        route["otherAmountThreshold"]
    );
}

fn curl(url: &str) -> String {
    let out = Command::new("curl")
        .args(["-sS", "-m", "30", "-H", "accept: application/json", url])
        .output()
        .expect("run curl");
    assert!(
        out.status.success(),
        "curl failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).expect("utf8")
}
