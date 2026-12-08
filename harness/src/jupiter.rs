//! Replay of a REAL Jupiter route inside LiteSVM.
//!
//! The route (instructions + address-lookup tables) is Jupiter's own output for a quote taken from
//! `api.jup.ag/swap/v2/build`; the account state is a read-only mainnet snapshot; the programs are the
//! deployed Jupiter v6 and Orca Whirlpool binaries. Nothing is mocked: the swap executes the real
//! on-chain code against the snapshotted pools. See `fixtures/jupiter-route.json` for provenance.
use base64::Engine;
use serde_json::Value;
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_message::AddressLookupTableAccount;
use solana_pubkey::Pubkey;

use crate::programs::{repo_root, require_so};
use crate::world::{World, pk};

pub const JUPITER_V6: &str = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
pub const WHIRLPOOL: &str = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
/// Orca Whirlpool account size and the byte offset of `reward_last_updated_timestamp`.
const WHIRLPOOL_ACCOUNT_LEN: usize = 653;
const WHIRLPOOL_REWARD_TS: usize = 261;

#[derive(Clone)]
pub struct Route {
    pub taker: Pubkey,
    pub in_amount: u64,
    pub out_quoted: u64,
    pub out_threshold: u64,
    pub compute_budget: Vec<Instruction>,
    pub setup: Vec<Instruction>,
    pub swap: Instruction,
    pub cleanup: Option<Instruction>,
    pub alts: Vec<AddressLookupTableAccount>,
    pub snapshot_slot: u64,
    pub snapshot_time: i64,
    accounts: Vec<(Pubkey, Account, bool)>, // (key, account, is_alt)
    pub route_labels: Vec<String>,
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_else(|| panic!("fixture field {k}"))
}
fn u(v: &Value) -> u64 {
    v.as_str()
        .map(|x| x.parse().unwrap())
        .or_else(|| v.as_u64())
        .expect("u64 field")
}

fn decode_ix(v: &Value) -> Instruction {
    let accounts = v["accounts"]
        .as_array()
        .expect("accounts")
        .iter()
        .map(|a| AccountMeta {
            pubkey: pk(s(a, "pubkey")),
            is_signer: a["isSigner"].as_bool().unwrap(),
            is_writable: a["isWritable"].as_bool().unwrap(),
        })
        .collect();
    Instruction {
        program_id: pk(s(v, "programId")),
        accounts,
        data: base64::engine::general_purpose::STANDARD
            .decode(s(v, "data"))
            .expect("ix data b64"),
    }
}

impl Route {
    pub fn fixture_path() -> std::path::PathBuf {
        repo_root().join("fixtures/jupiter-route.json")
    }

    pub fn load() -> Route {
        let raw = std::fs::read(Self::fixture_path())
            .expect("fixtures/jupiter-route.json (run fetch_jupiter)");
        let f: Value = serde_json::from_slice(&raw).expect("fixture json");
        let alt_keys: Vec<String> = f["address_lookup_tables"]
            .as_object()
            .expect("alts")
            .keys()
            .cloned()
            .collect();
        let mut accounts = vec![];
        for a in f["accounts"].as_array().unwrap() {
            let key = pk(s(a, "pubkey"));
            if a["executable"].as_bool().unwrap() {
                continue; // programs are loaded from their real deployed binaries instead
            }
            let acc = Account {
                lamports: a["lamports"].as_u64().unwrap(),
                data: base64::engine::general_purpose::STANDARD
                    .decode(s(a, "data_b64"))
                    .unwrap(),
                owner: pk(s(a, "owner")),
                executable: false,
                rent_epoch: 0,
            };
            accounts.push((key, acc, alt_keys.iter().any(|k| k == s(a, "pubkey"))));
        }
        let alts = f["address_lookup_tables"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(k, v)| AddressLookupTableAccount {
                key: pk(k),
                addresses: v
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| pk(x.as_str().unwrap()))
                    .collect(),
            })
            .collect();
        let ixs = |k: &str| -> Vec<Instruction> {
            f[k].as_array()
                .map(|a| a.iter().map(decode_ix).collect())
                .unwrap_or_default()
        };
        Route {
            taker: pk(s(&f, "taker")),
            in_amount: u(&f["in_amount"]),
            out_quoted: u(&f["out_amount_quoted"]),
            out_threshold: u(&f["other_amount_threshold"]),
            compute_budget: ixs("compute_budget_instructions"),
            setup: ixs("setup_instructions"),
            swap: decode_ix(&f["swap_instruction"]),
            cleanup: f["cleanup_instruction"]
                .is_object()
                .then(|| decode_ix(&f["cleanup_instruction"])),
            alts,
            snapshot_slot: f["provenance"]["snapshot_slot"].as_u64().unwrap(),
            snapshot_time: f["provenance"]["snapshot_block_time"].as_i64().unwrap(),
            accounts,
            route_labels: f["route_plan"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| format!("{} {}%", s(&r["swapInfo"], "label"), r["percent"]))
                .collect(),
        }
    }

    /// Byte offset of the little-endian `in_amount` inside the Jupiter route instruction data.
    pub fn in_amount_offset(&self) -> usize {
        let needle = self.in_amount.to_le_bytes();
        let hits: Vec<usize> = self
            .swap
            .data
            .windows(8)
            .enumerate()
            .filter(|(_, w)| *w == needle)
            .map(|(i, _)| i)
            .collect();
        assert_eq!(
            hits.len(),
            1,
            "in_amount must appear exactly once in route data (found {hits:?})"
        );
        hits[0]
    }

    /// A copy of the swap instruction whose input amount is changed (adversarial "builder bug").
    pub fn swap_with_in_amount(&self, amount: u64) -> Instruction {
        let mut ix = self.swap.clone();
        let o = self.in_amount_offset();
        ix.data[o..o + 8].copy_from_slice(&amount.to_le_bytes());
        ix
    }

    /// A copy of the swap whose *native* minimum output is exactly `min_out` atoms (the route data
    /// carries `quoted_out_amount` and `slippage_bps`; the program enforces
    /// `out >= quoted_out_amount * (10_000 - slippage_bps) / 10_000`). `min_out = 0` removes it.
    pub fn swap_with_min_out(&self, min_out: u64) -> Instruction {
        let mut ix = self.swap.clone();
        let o = self.in_amount_offset();
        assert_eq!(
            u64::from_le_bytes(ix.data[o + 8..o + 16].try_into().unwrap()),
            self.out_quoted,
            "route layout: quoted_out_amount follows in_amount"
        );
        ix.data[o + 8..o + 16].copy_from_slice(&min_out.to_le_bytes());
        ix.data[o + 16..o + 18].copy_from_slice(&0u16.to_le_bytes());
        ix
    }

    /// A copy of the swap with both its input amount and its native minimum output rewritten.
    pub fn swap_with(&self, in_amount: u64, min_out: u64) -> Instruction {
        let mut ix = self.swap_with_min_out(min_out);
        let o = self.in_amount_offset();
        ix.data[o..o + 8].copy_from_slice(&in_amount.to_le_bytes());
        ix
    }

    /// The Orca Whirlpool state account the route trades against (SOL is token A, USDC token B).
    pub fn pool_key(&self) -> Pubkey {
        self.accounts
            .iter()
            .find(|(_, a, _)| a.owner == pk(WHIRLPOOL) && a.data.len() == WHIRLPOOL_ACCOUNT_LEN)
            .map(|(k, _, _)| *k)
            .expect("route has a whirlpool state account")
    }

    /// Sandbox stress: move the spot pool's price by `bps` (positive = SOL worth more USDC) *after*
    /// the quote, as a market move would. Only `sqrt_price` and `tick_current_index` change; the
    /// swap that follows is still the real Whirlpool program executing against that state.
    pub fn shift_pool_price_bps(&self, w: &mut World, bps: i32) {
        let key = self.pool_key();
        let mut acc = w.ctx.svm.get_account(&key).expect("pool installed");
        assert_eq!(
            &acc.data[101..133],
            crate::world::wsol_mint().as_ref(),
            "SOL must be token A"
        );
        let sqrt = u128::from_le_bytes(acc.data[65..81].try_into().unwrap());
        let ratio = 1.0 + f64::from(bps) / 10_000.0;
        let new_sqrt = ((sqrt as f64) * ratio.sqrt()) as u128;
        let tick = i32::from_le_bytes(acc.data[81..85].try_into().unwrap());
        let dtick = (ratio.ln() / 1.0001f64.ln()).round() as i32;
        acc.data[65..81].copy_from_slice(&new_sqrt.to_le_bytes());
        acc.data[81..85].copy_from_slice(&(tick + dtick).to_le_bytes());
        w.ctx.svm.set_account(key, acc).expect("shift pool");
    }

    /// A copy of the swap instruction with the destination (quote) token account replaced.
    pub fn swap_with_account(&self, index: usize, key: Pubkey) -> Instruction {
        let mut ix = self.swap.clone();
        ix.accounts[index].pubkey = key;
        ix
    }

    /// Install programs + account snapshot + clock into the world. Idempotent.
    pub fn install(&self, w: &mut World) {
        let svm = &mut w.ctx.svm;
        for (name, id) in [("jupiter_v6", JUPITER_V6), ("orca_whirlpool", WHIRLPOOL)] {
            let elf = std::fs::read(require_so(name)).expect("read program");
            svm.add_program(pk(id), &elf)
                .unwrap_or_else(|e| panic!("load {name}: {e:?}"));
        }
        for (key, acc, is_alt) in &self.accounts {
            let mut acc = acc.clone();
            if acc.owner == pk(WHIRLPOOL) && acc.data.len() == WHIRLPOOL_ACCOUNT_LEN {
                // Time-normalise the pool: the local chain's clock starts at 0 (not at mainnet
                // time), and Whirlpool refuses to run its reward accounting backwards in time.
                // Only `reward_last_updated_timestamp` changes; price, liquidity, fees and ticks --
                // everything the swap output depends on -- are the snapshot's.
                acc.data[WHIRLPOOL_REWARD_TS..WHIRLPOOL_REWARD_TS + 8]
                    .copy_from_slice(&0u64.to_le_bytes());
            }
            if *is_alt {
                // Address-lookup tables are only usable at slots > last_extended_slot; the local
                // chain runs at tiny slot numbers, so normalise that single meta field. The address
                // list (what the route depends on) is untouched.
                acc.data[12..20].copy_from_slice(&0u64.to_le_bytes());
            }
            svm.set_account(*key, acc).expect("set snapshot account");
        }
        // Lookup tables are only usable at slot >= 1; advance the local chain a little (~0.4 s/slot).
        svm.warp_to_slot(100);
        let mut clock = svm.get_sysvar::<solana_clock::Clock>();
        clock.unix_timestamp = 40;
        svm.set_sysvar(&clock);
    }
}
