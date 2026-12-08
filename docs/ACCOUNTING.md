# Heddle accounting specification

*Status: implemented in guard v3 (`programs/heddle-guard`, SBF sha256 `5e9133e2…18bba`, 43,720 bytes) and validated
against the real Phoenix Eternal / Ember / Hawkeye binaries in LiteSVM. Every number below can be regenerated
(`cd harness && cargo test`). Nothing here is a statement about mainnet; see `docs/MAINNET.md`.*

The guard enforces three conditions on one atomic "reduce the matched hedge" transaction. This document says exactly
what each one measures, in which units, from which accounts, and where the model stops.

| # | Condition the user authorised | Measured from | Guard error when broken |
|---|---|---|---|
| 1 | **Exact position changes.** Spot falls by exactly `q`, the SOL-PERP position rises by exactly `q` (lots), net exposure `E = S + P·k` is unchanged, individually *and* in aggregate | wallet/ATA lamports and token amounts; Hawkeye `view_margin_for_asset.base_lots` | `SpotDeltaMismatch`, `PerpDeltaMismatch`, `ExposureInvariantViolated` |
| 2 | **Minimum USDC received** in the designated wallet account | token amount of the canonical USDC ATA before (`expected_quote_before`) and after | `ProceedsBelowMinimum` |
| 3 | **Maximum combined unwind cost** (paired spread + fees actually in the accounting) | USDC equity `A = W + C + Q + F` read live from Phoenix and the wallet, before and after | `CostBoundViolated`, `EquityAboveCeiling` |

Condition 1 gives *correctness* (the right amounts moved), condition 3 gives *acceptable economics*; neither
substitutes for the other, and condition 2 pins the cash the user asked for. The three are independent: the scenario
suite contains cases where only one of them fails (see `docs/PROOF.md`).

---

## 1. Units

* One Phoenix **quote lot** of the SOL market is one **atom** (10⁻⁶) of the 6-decimal quote token. Verified:
  `mark_price_ticks × 100 == mark × 0.01 × 10⁶` and a deposit of *n* USDC atoms credits exactly *n* collateral lots
  (`harness/tests/accounting.rs::quote_lot_is_one_usdc_atom_and_ember_wraps_one_to_one_with_canonical_usdc`).
* One SOL-PERP **base lot** is 10⁷ lamports (0.01 SOL). `k = atoms_per_lot = 10^(spot_decimals − base_lot_decimals)` is
  read from Phoenix's own `PerpAssetMap` on-chain, never from the client.
* All guard arithmetic is integer: `u64` for token/lamport balances, `i64` for lots and equity terms, `i128` for
  products and sums, every operation checked (`Overflow` on failure). There is no floating point and no division.

## 2. The equity model `A = W + C + Q + F`

```
A = W + C + Q + F          (USDC atoms)
W  wallet USDC           token amount of the signer's canonical associated token account for the quote mint
C  Phoenix collateral    Hawkeye view_margin.collateral_quote_lots           (deposits + realised P&L − fees + settled funding)
Q  quote basis           Hawkeye view_margin_for_asset.virtual_quote_lots    (signed; positive for a short)
F  unsettled funding     Hawkeye view_margin_for_asset.unsettled_funding_quote_lots
```

`A` deliberately contains **no mark price**: it is cash, not mark-to-market. That is what makes it usable as a
cost meter.

### 2.1 Why `A_before − A_after` is the unwind cost

Sell `q` SOL spot and buy back `q` of the short at the perp book. Let `R` be the USDC that arrives in the wallet,
`N` the fill notional and `f` the taker fee Phoenix charges, both from the venue's own response.

* The spot leg raises `W` by `R`.
* The perp leg: `C + Q + F` falls by exactly `N + f` — Phoenix moves the notional between `Q` and `C` as realised
  P&L and takes the fee from `C`; unsettled funding is settled into `C` without changing `C + F`.

so

```
A_before − A_after  =  (N + f) − R        # what you paid to close the short, minus what you were paid for the SOL
```

This identity was checked **to the atom** against Phoenix's own matching-engine CPI response
(`num_quote_lots_in = N + f`) for a partial close, a full close, with and without accrued funding in both
directions, and for a short opened at a very different entry price
(`harness/tests/accounting.rs`, four tests, real binaries).

### 2.2 Why the reference price cancels

Let `m` be any reference price. The economic equity of the strategy is `T = A + (S − |P|·k)·m`-style
mark-to-market on the net SOL position (`S` spot, `P` signed perp). Condition 1 forces `S + P·k` to be exactly
unchanged, so the `m`-term does not move and `ΔT = ΔA` for every `m`. A price move between review and execution
therefore cannot change the measured cost, and an unrealised gain on the short cannot pay for it
(scenario `unrealised-profit-cannot-pay-for-cost`: Heddle rejects, lanes A and B commit an over-budget unwind).

The cost check is only meaningful *given* condition 1, which is why Post evaluates the exposure invariant before it
evaluates the cost bound.

What the number contains: the spot leg's price impact and venue fee (inside `R`), the perp leg's spread, slippage and
taker fee, and the difference between the two legs' execution prices. What it does **not** contain: the Solana
transaction fee and any rent (SOL; reported by the client from transaction metadata, not by the receipt; the priority fee is bounded by the frame), and any move of the market *after* the
transaction.

### 2.3 Funding

Accrued funding is part of `A_before` already (`F`). When Phoenix settles it during the order it moves from `F`
into `C`; `C + F` is unchanged, hence **funding is neither a cost nor a profit of the unwind**
(`funding_settles_into_collateral_without_changing_equity_in_both_directions`: identical fill, identical `ΔA`, whether
the short had been receiving or paying funding).

Funding that accrues *between review and execution* changes `A_before` itself. See §4 for the consequence.

### 2.4 Flat positions

After a full close `position_count == 0`, `Q == 0` and `F == 0` (verified). A flat account with a lingering basis
would be double-counted against collateral, so the guard refuses to proceed if it ever sees one.

### 2.5 Entry price

Realised P&L is not execution cost. A short opened ten dollars higher carries a large unrealised gain; its unwind
cost is still exactly `(N + f) − R` (`original_entry_price_does_not_change_the_unwind_cost`; scenario
`different-entry-price` is a three-way tie).

## 3. Eligibility: the smallest model we can prove

The guard measures what it can prove and refuses everything else — "unsupported" means *refused*, never *estimated*.
`supported_account` (evaluated at Pre **and** Post, on the trader account the order targets) requires:

| Rule | Why |
|---|---|
| `is_liquidatable == 0` | an unwind of a liquidatable account is outside the model |
| `position_count == 1` while open, `0` once flat | a second position would add equity terms we do not read |
| flat ⇒ `virtual_quote == 0` and `unsettled_funding == 0` | no stale basis |
| `effective_collateral == collateral + discounted_uPnL + unsettled_funding` | Phoenix credits **no spot collateral** (it would be invisible to the USDC accounting) |
| `margin_view.{initial,maintenance}_margin == asset_view.{…}` and `margin_view.unsettled_funding == asset_view.unsettled_funding` | every unit of margin and funding belongs to the authorised market |

Account-level checks that precede it (`Ctx::load`): the trader account is owned by Phoenix and its authority is the
signer; the spot and quote accounts are the signer's *canonical* associated token accounts; every Phoenix account read
is owned by the Phoenix program; Ember's state is the PDA `[Phoenix, "state"]` owned by Ember.

**Denomination (fake vs canonical USDC).** Wallet USDC and Phoenix collateral are the same unit only if Ember — the
program that wraps wallet USDC into Phoenix collateral 1:1 — maps exactly the authorised quote mint to exactly
Phoenix's canonical collateral mint. The guard reads Ember's state (`EMBER_USDC_OFFSET = 40`,
`EMBER_WRAPPER_OFFSET = 72`, length 136, 8-byte discriminator) and compares it with `quote_mint` and the global
config's canonical mint (`QuoteMappingMismatch` otherwise). Only **one** quote mint is ever added into `A`; there is
no summing of USDC-like balances of different mints.

*Sandbox note.* The Phoenix LiteSVM fixtures ship a synthetic USDC mint. The harness rewrites Ember's state (and the
vault's mint) in the sandbox so it maps the **canonical mainnet USDC mint** `EPjFWdd5…`; the guard's mapping check
is therefore the same check mainnet would run. This is disclosed in every evidence file's `provenance` and is the only
state we rewrite in the accounting path.

**What the user sees when the model does not apply.** The client runs the same two Hawkeye views off-chain before
offering the unwind. If any rule fails the product states the exact rule ("combined-cost bound unavailable: this account also holds a
position in another market") and does not build a transaction. The on-chain guard repeats the check, so a client
that skipped it still cannot commit an unbounded unwind: `UnsupportedAccount` / `QuoteMappingMismatch`.

## 4. How the bound is enforced — the stateless pair

The guard stores nothing between Pre and Post (no PDA, no rent). The authorisation therefore carries **two** numbers:

* `equity_before_max_atoms` (**ceiling**, checked at Pre): the live `A` may not be *higher* than the state the user reviewed;
* `equity_after_min_atoms` (**floor**, checked at Post): the measured `A` after the unwind may not be lower than this.

Since `A_before ≤ ceiling` and `A_after ≥ floor`:

```
cost = A_before − A_after  ≤  ceiling − floor        # the enforced bound, whatever A_before turned out to be
```

and `ceiling − floor ≥ 0` is validated at Pre (`BadParams`). The reference client sets `ceiling = A_reviewed`
and `floor = A_reviewed − max_cost`, so with unchanged state the user's limit is enforced exactly (a cost equal to the
limit commits, one atom more is rejected — scenarios `cost-equals-limit`, `cost-one-atom-over-limit`).

**Drift between review and landing is handled conservatively, and we say so:**

| Drift | Result | Why |
|---|---|---|
| `A_before` lower than reviewed (e.g. funding accrued against you) | cost allowance shrinks by the drift; may reject with `CostBoundViolated` although the unwind itself was cheap | the floor is absolute |
| `A_before` higher than reviewed (e.g. funding accrued in your favour) | `EquityAboveCeiling` | otherwise the allowance would silently widen |

Both are *false rejections of valid executions* (the two valid-but-rejected cases in the Heddle lane of the suite).
They never cause an unauthorised commit. A client may add an explicit **drift allowance `D`**
(`ceiling = A_reviewed + D`, `floor = A_reviewed − max_cost`), which raises the worst-case enforced cost to `max_cost + D`
and is shown to the user as such; the reference harness uses `D = 0` and recovers from both false rejections with a *refreshed authorisation* (re-read, re-show, re-approve with the same limits; `harness/tests/refresh.rs`).

The Pre record (`HDDLPRE1`, 96 bytes) and the receipt (`HDDLRCPT` v2, 192 bytes) are emitted with `sol_log_data` and
carry the measured `W, C, Q, F`, `A`, the ceiling, the floor and every before/after quantity, so the receipt shows
**what was measured, not what was intended**.

## 5. Order of checks

Pre: authorisation (expiry, lot size, direction — a short may be reduced toward zero, never through it) → stale spot →
stale quote → stale perp → eligibility → Ember mapping → ceiling → Pre record.
Post: spot delta → perp delta → exposure invariant → proceeds → eligibility → Ember mapping → cost floor → receipt.

The transaction frame (single Pre, single Post last, only ComputeBudget before Pre, allow-listed instructions between,
exactly one Jupiter route over the user's own accounts, exactly one reduce-only IOC Phoenix market order for this
trader/market within the authorised price bound) is verified at Pre; see `docs/ARCHITECTURE.md`.

## 6. Rounding and boundaries

There is no rounding in the guard. The only rounding is inside Phoenix (fee and notional per fill), and it is already
inside the measured state. One-unit boundaries are tested in both directions: `cost == limit` commits in every lane,
`cost == limit + 1` is rejected only by Heddle; proceeds are compared with `>=` against `q0 + min_out`.

## 7. Validation evidence

| Claim | Evidence |
|---|---|
| quote lot = 1 USDC atom; Ember wraps 1:1 with the canonical mint | `accounting.rs::quote_lot_is_one_usdc_atom_…` |
| `ΔA = −(N + f)` for partial and full close, to the atom; flat ⇒ no basis, no funding, no position | `accounting.rs::equity_change_equals_the_perp_cash_flow_…` |
| funding moves F→C and never changes cost, in both directions | `accounting.rs::funding_settles_into_collateral_…` |
| entry price does not change cost | `accounting.rs::original_entry_price_…` |
| the guard's on-chain `A` equals the independent SDK reading of the same state (25 readings: Pre and receipt) | `tests/scenarios.rs` cross-check |
| every committed unwind's measured cost lies inside the enforced bound (8 commits) | `tests/scenarios.rs` cross-check |
| the guard rejects each constraint violation with its own error, and 14/14 frame attacks | `evidence/evidence.json`, `docs/PROOF.md` |

## 8. What is not guaranteed

* **Not a price guarantee.** The bound limits what the unwind costs *relative to your own pre-trade equity*. It says
  nothing about whether the book was good value, and nothing about the market after the transaction.
* **Market, funding, liquidation, basis and oracle risk of the remaining position** are untouched. Heddle removes
  *execution leg risk* only.
* **Unsupported accounts are refused**: more than one position, spot collateral held inside Phoenix, a liquidatable
  account, unusual Ember mapping. Isolated-margin hedges are not yet modelled.
* **Dependence on Phoenix / Ember / Jupiter semantics.** The model reads Phoenix's own views. A protocol upgrade that
  changes the meaning of those fields may start rejecting (fail-safe) or, in the worst case, mis-measure. The program
  binaries used are pinned by sha256 in `fixtures/programs.lock.json` and recorded in every evidence file.
* **`max_basis_bps` is reserved and must be zero.** No coherence bound between the two legs' prices is activated
  until its exact semantics and versioning ship; condition 3 already bounds the *total* paired cost.
* **No audit.** This specification, the guard and the harness have not been independently audited.
