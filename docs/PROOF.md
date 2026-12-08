# Heddle proof: what was measured, how, and what it does not show

All results here come from `evidence/evidence.json` (schema `heddle.evidence/2`) and were produced by
`cd harness && cargo run --bin run_scenarios`, asserted by `cargo test` (`tests/scenarios.rs`). Provenance of every
record: **`litesvm-local`** — the deployed mainnet binaries of Jupiter v6, Orca Whirlpool, Phoenix Eternal / Ember /
Hawkeye (sha256-pinned in `fixtures/programs.lock.json`) and Heddle's guard run inside LiteSVM against a read-only
snapshot of mainnet state (Jupiter route fetched keyless from `api.jup.ag`, slot 478740075). Nothing was sent to any
network and no funds are involved. Only the guard is ours; the sandbox perturbations (a shifted pool price, a thinner
book, an extra position, accrued funding) are explicit events applied *after* the quote.

## 1. The question

*Does the guard add anything over what a careful builder can already do with native instruction limits?*
The same user intent — "reduce the matched portion: sell 4 SOL spot through Jupiter, buy back 400 lots of the SOL-PERP
short on Phoenix" — is executed in three lanes:

| Lane | What it is |
|---|---|
| **A** | Two separate transactions (swap, then reduce-only order). The status quo. |
| **B** | One atomic transaction with the strongest *native* limits: exact-quantity swap with `min_out`, reduce-only order with a price limit and `min_base_lots_to_fill = full size` (fill-or-kill behaviour). Two tunings: *split* (each leg gets half the cost headroom) and *wide* (each leg gets all of it). |
| **C** | B's legs plus Heddle's Pre/Post guard enforcing the three conditions of `docs/ACCOUNTING.md` on-chain. |

Each lane is judged by an **independent oracle** that sees only measured state (wallet, Phoenix position, USDC equity),
never the lane's own verdict, on: *valid execution completed*, *unauthorised outcome committed* (an exposure leak or
another unauthorised change), *valid opportunity rejected*, *correctly rejected*. A scenario "has a valid execution"
when the oracle finds one that satisfies every authorised condition.

## 2. Result (23 like-for-like scenarios, 10 of which have a valid execution)

| | Valid completed | Valid wrongly rejected | Unauthorised outcomes committed | Correctly rejected (of 13 invalid) |
|---|---|---|---|---|
| A separate txs | 9 / 10 | 1 | **11** (5 exposure leaks, 6 other) | 2 |
| B native atomic (split) | 9 / 10 | 1 | **9** (3 leaks, 6 other) | 4 |
| B native atomic (wide) | 10 / 10 | 0 | **10** (3 leaks, 7 other) | 3 |
| **C Heddle** | 8 / 10 | 2 | **0** | 13 |

Plus 14 attacks on the guard's own transaction frame (no Post, trailing instruction, duplicate Pre, second swap,
limit order, not-reduce-only, price above bound, expired authorisation, ceiling below equity, lot mismatch, Post with
other accounts, forged decimals, a priority-fee burn, a mis-sized swap): **14/14 rejected**, each by its own error code.

How to read it honestly:

* **A careful native atomic transaction (lane B) already stops the headline leg-risk failures** — a partial or zero perp
  fill and native slippage — and ties Heddle on every ordinary case. Lane A does not.
* **What B cannot express** is a *combined* cost limit across two venues. B has a tuning dilemma: *split* rejects the
  valid cross-leg trade (one leg worse, the other better, total inside budget); *wide* commits the over-budget one.
  There is no per-leg setting that does both. Heddle measures the sum.
* B also cannot bind the transaction to the reviewed state, to exact quantities independent of the builder
  (`builder-sells-double`, `builder-reduces-wrong-size`), or against injected instructions
  (`proceeds-stolen`, `sol-drained`); the guard's allow-list and exact-delta checks catch these.
* **Heddle is not free and is sometimes too strict.** Two valid executions are rejected: funding drifting after review
  (adverse → `CostBoundViolated`, favourable → `EquityAboveCeiling`; see `docs/ACCOUNTING.md` §4). Median compute is
  ~206k CU versus ~110k (the guard's own overhead is ~96k CU), the transaction is ~230 bytes larger (942 vs 710), and the
  guard binary is 43,720 bytes.
* **The two false rejections are recoverable, transparently.** `tests/refresh.rs` replays both drift scenarios: the
  original authorisation is rejected (`CostBoundViolated` / `EquityAboveCeiling`), the client re-reads the account, shows
  the user the new numbers, and a **refreshed authorisation** — same quantity, same minimum proceeds, same maximum cost,
  re-based on the live equity, new nonce, approved again by the user — commits within the unchanged limits. The
  headline counts above deliberately keep these as rejections.
* **Ties are real:** ordinary full/partial close, small drift, funding received or paid *before* review, a different entry
  price, and the exact boundary (`cost == limit`) commit in every lane.
* The counts describe a fixed, deterministic scenario set — a design choice, not market statistics, adoption, or a
  claim about how often these events happen.

## 3. Every scenario

Legend: ✓ the lane did the right thing, ✗ it did not. "B-wide" is B with each leg allowed the full headroom.

| Scenario | Valid run exists | A | B | B-wide | **C Heddle** | First failing guard check |
|---|---|---|---|---|---|---|
| `ordinary-partial-close` | yes | commit ✓ | commit ✓ | commit ✓ | commit ✓ |  |
| `ordinary-full-close` | yes | commit ✓ | commit ✓ | commit ✓ | commit ✓ |  |
| `ordinary-small-drift` | yes | commit ✓ | commit ✓ | commit ✓ | commit ✓ |  |
| `perp-partial-fill` | no | **exposure leak ✗** | reject ✓ | reject ✓ | reject ✓ | `perp_delta` |
| `perp-no-fill` | no | **exposure leak ✗** | reject ✓ | reject ✓ | reject ✓ | `perp_delta` |
| `over-budget-each-leg-within-limit` | no | reject ✓ | reject ✓ | **unauthorized change ✗** | reject ✓ | `cost` |
| `valid-cross-leg-tradeoff` | yes | **valid rejected ✗** | **valid rejected ✗** | commit ✓ | commit ✓ |  |
| `min-proceeds-violated-economics-fine` | no | reject ✓ | reject ✓ | reject ✓ | reject ✓ | `proceeds` |
| `min-proceeds-violated-no-native-limit` | no | **unauthorized change ✗** | **unauthorized change ✗** | **unauthorized change ✗** | reject ✓ | `proceeds` |
| `cost-equals-limit` | yes | commit ✓ | commit ✓ | commit ✓ | commit ✓ |  |
| `cost-one-atom-over-limit` | no | **unauthorized change ✗** | **unauthorized change ✗** | **unauthorized change ✗** | reject ✓ | `cost` |
| `stale-perp-position` | no | **unauthorized change ✗** | **unauthorized change ✗** | **unauthorized change ✗** | reject ✓ | `unchanged` |
| `stale-spot-balance` | no | **unauthorized change ✗** | **unauthorized change ✗** | **unauthorized change ✗** | reject ✓ | `unchanged` |
| `funding-accrues-against-you-after-review` | yes | commit ✓ | commit ✓ | commit ✓ | **valid rejected ✗** | `cost` |
| `funding-accrues-in-your-favour-after-review` | yes | commit ✓ | commit ✓ | commit ✓ | **valid rejected ✗** | `ceiling` |
| `funding-received-before-review` | yes | commit ✓ | commit ✓ | commit ✓ | commit ✓ |  |
| `funding-paid-before-review` | yes | commit ✓ | commit ✓ | commit ✓ | commit ✓ |  |
| `different-entry-price` | yes | commit ✓ | commit ✓ | commit ✓ | commit ✓ |  |
| `unrealised-profit-cannot-pay-for-cost` | no | **unauthorized change ✗** | **unauthorized change ✗** | **unauthorized change ✗** | reject ✓ | `cost` |
| `builder-sells-double` | no | **exposure leak ✗** | **exposure leak ✗** | **exposure leak ✗** | reject ✓ | `spot_delta` |
| `builder-reduces-wrong-size` | no | **exposure leak ✗** | **exposure leak ✗** | **exposure leak ✗** | reject ✓ | `legs` |
| `proceeds-stolen` | no | **unauthorized change ✗** | **unauthorized change ✗** | **unauthorized change ✗** | reject ✓ | `shape` |
| `sol-drained` | no | **exposure leak ✗** | **exposure leak ✗** | **exposure leak ✗** | reject ✓ | `shape` |
| `bypass-missing-post` | no | — | — |  | reject ✓ | `shape` |
| `bypass-trailing-instruction` | no | — | — |  | reject ✓ | `shape` |
| `bypass-duplicate-pre` | no | — | — |  | reject ✓ | `shape` |
| `bypass-post-other-accounts` | no | — | — |  | reject ✓ | `shape` |
| `bypass-second-swap` | no | — | — |  | reject ✓ | `legs` |
| `bypass-limit-order` | no | — | — |  | reject ✓ | `shape` |
| `bypass-not-reduce-only` | no | — | — |  | reject ✓ | `legs` |
| `bypass-price-above-bound` | no | — | — |  | reject ✓ | `legs` |
| `bypass-expired-authorization` | no | — | — |  | reject ✓ | `fresh` |
| `bypass-equity-ceiling` | no | — | — |  | reject ✓ | `ceiling` |
| `bypass-lot-mismatch` | no | — | — |  | reject ✓ | `lot_size` |

Per-scenario narratives, the conditions the user approved, the oracle's record and every lane's before/after state
and transaction logs are in `evidence/evidence.json` and `evidence/logs/<scenario>/<lane>-<n>.log`.

## 4. Cross-checks that make the numbers trustworthy

* The guard's own on-chain equity (Hawkeye through CPI) equals the independent Rise-SDK reading to the atom in all
  25 Pre/receipt readings; every committed unwind's cost lies inside the bound the guard enforced; receipt
  components sum to the receipt equity (`tests/scenarios.rs`).
* The equity model itself is validated against Phoenix's matching-engine response for partial/full close, funding in
  both directions and different entry prices (`tests/accounting.rs`; `docs/ACCOUNTING.md` §7).
* The suite is deterministic: regenerating the evidence changes nothing except the recorded commit hash.
* `tests/guarded_unwind.rs` runs the full Heddle transaction (compute budget + Pre + Jupiter route + reduce-only order +
  Post) and prints the receipt; `phoenix_basics.rs` checks the Phoenix integration alone.

## 5. Limits of this proof

* LiteSVM, not a live cluster: no network latency, no competing transactions, no real order-book dynamics. The Phoenix
  book is the test crate's seeded book; sandbox events model what *could* go wrong, they do not estimate how often.
* One route (4 SOL via Whirlpool) and one market (SOL-PERP). Larger sizes, other pools and multi-hop routes are untested.
* Not covered end-to-end: accounts the guard refuses (a second position, spot collateral inside Phoenix, a liquidatable
  account) — the eligibility rules are implemented and specified but only the happy-path account is exercised in the suite.
* The guard is unaudited. See `docs/SECURITY.md`.
* The devnet deployment (§6) carries the same bytes, but devnet has no Phoenix or Jupiter, so no unwind can be
  executed there.

## 6. Devnet deployment of the guard

| | |
|---|---|
| Program id | `3p6oKbkC3Ek9dstxLBxUMHZzNia34Dm7oo5Ty7ggYBdL` |
| Cluster | devnet (provenance: `devnet`) |
| ProgramData | `J8ZYqTkb1yu6dD75uviBKSRWncT8im5efG41j36NmQyj` |
| Latest upgrade signature | `EimiGAJoQ1jWGiMbusESTEVbqZEsStZy9GkyM6YCRHH9YPaFigTsg6ToczyoNxktFpD1mRXGwKThFvunLjW3fvJ` |
| Last deployed slot | 530719352 |
| Upgrade authority | `7625sVAkYgNiPsk9Z78rgCrAvtmpTcEGoyGNdkKHhFEm` (hackathon deployer, devnet only) |
| Size / sha256 | 43,720 bytes / `5e9133e2383eaccd4f0e6952894b6b3734c3c4624fb3b59f2927b02ad7718bba` |

`solana program dump` of the deployed program hashes to the same sha256 recorded in `evidence/evidence.json`.
Verify: `solana -u devnet program dump 3p6oKb…BdL out.so && sha256sum out.so`.

## 7. Reproduce

```bash
scripts/bootstrap-toolchain.sh && source ~/toolchain/env.sh      # Rust + Agave/Solana CLI
cd programs/heddle-guard && cargo build-sbf && sha256sum target/deploy/heddle_guard.so
cd ../../harness && cargo test                                    # accounting, guarded unwind, 37 scenarios (~2 min)
cargo run --bin run_scenarios                                     # regenerates ../evidence
```
