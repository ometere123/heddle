# Architecture

```
 wallet ──signs──▶ one v0 transaction
                    ├─ ComputeBudget (optional, before Pre only)
                    ├─ heddle::Pre(Params v3)     reads live state, checks frame + authorisation, logs PreRecord
                    ├─ [ATA create | System wrap | SyncNative]      plumbing bound to the user's own accounts
                    ├─ Jupiter v6 route (exactly one)               sells exactly q SOL into the user's USDC account
                    ├─ [SPL CloseAccount]
                    ├─ Phoenix PlaceMarketOrder (exactly one)       reduce-only IOC, this trader, this market, price bound
                    └─ heddle::Post (1 byte, last)                  re-reads state, enforces the three conditions, logs Receipt
```

## Components

| Path | Role |
|---|---|
| `programs/heddle-guard` | The on-chain verifier (pinocchio, no_std, stateless, 43,720 B). The only program we deploy. |
| `crates/heddle-ix` | Shared wire format: `Params` v3 (164 B), `PreRecord` (96 B), `Receipt` v2 (192 B), `GuardError` 6000–6030, program ids. |
| `harness/` | LiteSVM world with the **real mainnet binaries** (Phoenix Eternal/Ember/Hawkeye/Flight/Flicker, Jupiter v6, Whirlpool); accounting tests, guarded unwind, the A/B/C scenario engine, evidence writer. |
| `evidence/` | Generated, committed proof (`heddle.evidence/2`), golden vectors for SDK conformance, per-lane program logs. |
| `web/` | Next.js app: the five-step journey and the proof surface, reading only `evidence/` (replay) — see `docs/DESIGN.md`. |
| `worker/` | Cloudflare Worker: server-side RPC proxy (Helius → OrbitFlare → public), keys never reach the browser. |
| `infra/` | Vercel smoke test (native LiteSVM in a function) and CI scripts, incl. the no-AI-at-runtime scan. |

## The guard in one page

* **Stateless.** No PDA, no rent. `Post` carries one byte; it takes its parameters from the unique `Pre` found through the
  instructions sysvar. `Pre` and `Post` have identical account lists.
* **Frame (verified at Pre).** Top-level only; exactly one `Pre`, exactly one `Post`, `Post` last; only ComputeBudget before
  `Pre`; between them only an allow-list (one parsed Jupiter route — user signer, wSOL source, quote destination, exact `in_amount`, no platform fee — one reduce-only IOC Phoenix market
  order for this trader/market within the price bound, SPL SyncNative/CloseAccount, ATA create, a System transfer user →
  own wSOL account). Anything else is `DisallowedInstruction`; a second swap is `SpotLegMismatch`.
* **Account binding.** Signer = the Phoenix trader's authority; spot/quote accounts are the signer's canonical associated token
  accounts; Phoenix accounts are owned by Phoenix; Ember's state is its PDA owned by Ember; the order's accounts equal the
  guard's.
* **Reads.** Token/lamport balances directly; the signed perp position, collateral, quote basis and funding through Hawkeye
  view CPIs (return data); lot size from Phoenix's `PerpAssetMap`. Nothing numeric is trusted from the client except the
  authorisation itself.
* **Conditions (Post).** Exact spot delta, exact perp delta, unchanged aggregate exposure, proceeds ≥ minimum, USDC equity
  ≥ floor (`docs/ACCOUNTING.md`). Any failure reverts the whole transaction.
* **Outputs.** `HDDLPRE1` and `HDDLRCPT` v2 via `sol_log_data`; the receipt records what was *measured*.

## Why Solana

Atomic composition of two independent programs (Jupiter spot, Phoenix perps) in one transaction, plus instruction
introspection and CPI return data from Phoenix's own view program, is what lets a 42 KB verifier turn "the transaction
succeeded" into "the portfolio ended where the user authorised" — on-chain, noncustodial, with no operator in the loop.
This cannot be done across chains or by an off-chain service that only sees instruction success.

## Trust boundaries

User key → signs. Heddle guard → verifies, holds nothing. Phoenix/Jupiter/Ember → trusted for their own semantics (pinned
hashes tested; see `docs/SECURITY.md`). Frontend/Worker → untrusted for correctness: the chain re-checks everything. No AI/LLM
exists in any runtime path; CI fails the build if a model-provider dependency appears.
