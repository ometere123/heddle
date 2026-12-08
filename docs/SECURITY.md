# Security notes

**No audit has been performed.** Everything below is the author's own review plus tests; do not read it as assurance.
Heddle is a hackathon prototype; mainnet execution is disabled and no real funds are involved.

## What the guard defends against (tested)

| Threat | Defence | Evidence |
|---|---|---|
| Partial / zero perp fill still "succeeds" | exact perp delta | `perp-partial-fill`, `perp-no-fill` |
| Builder sells or reduces the wrong size | exact deltas + order/route binding | `builder-sells-double`, `builder-reduces-wrong-size` |
| Injected transfer drains proceeds or SOL | instruction allow-list | `proceeds-stolen`, `sol-drained` |
| Cost beyond the user's limit, even with each leg inside its own limit | USDC equity floor | `over-budget-each-leg-within-limit`, `cost-one-atom-over-limit` |
| Stale review (position or balance changed) | exact-equality stale checks at Pre | `stale-perp-position`, `stale-spot-balance` |
| Unrealised profit masking cost | equity excludes marks | `unrealised-profit-cannot-pay-for-cost` |
| Missing/duplicate/misplaced guard instructions, second swap, limit order, non-reduce-only, price above bound, expired authorisation, lot mismatch, ceiling below equity | frame verification | 14/14 `bypass-*` scenarios |

## Trust model (read this first)

The guard enforces **what the signed authorisation (`Params`) says**, not what the user meant. `Params` travels inside the
transaction the builder assembles, and a wallet cannot interpret it. The product therefore must (and the reference
client does) re-derive every `Params` field from the user's reviewed numbers and display them before signing. A malicious
frontend that shows one thing and signs another is **not** defeated by the guard; it is defeated only by an independent
client or by the user comparing the receipt with what they approved. The guard defeats a *builder who has to stay within the
authorisation*, and unexpected on-chain outcomes (partial fills, drift, injected instructions).

## Independent adversarial review (2026-12-08) and what changed

A read-only reviewer examined `programs/heddle-guard` and `crates/heddle-ix` against these docs. Findings and outcome:

| Finding | Severity | Outcome |
|---|---|---|
| `spot_decimals` was client-asserted, letting a builder rescale lot arithmetic and under-sell spot | Critical | **Fixed**: native-SOL mode only, `spot_decimals == 9` enforced; token mode disabled. Test `bypass-forged-decimals`. |
| Jupiter leg checked only for account presence, not source/destination/amount/fee | High | **Fixed**: one pinned route layout parsed (user signer, wSOL source, quote destination, mints, `in_amount` == authorised sale, no platform fee). Test `bypass-swap-sells-other-amount`, `builder-sells-double`. Route-plan internals are still not parsed. |
| Unbounded priority fee burns SOL before any check | High | **Fixed (bounded)**: price ≤ 500,000 µ-lamports/CU, limit ≤ 1.4M CU, `RequestUnits` refused (worst case ≈ 0.0007 SOL). Test `bypass-priority-fee`. |
| Perp market not pinned to SOL | High | **Fixed**: Phoenix asset-map symbol must be `SOL`. |
| Dust-griefing: 1 lamport/atom sent to the user's accounts breaks exact-equality stale checks | High | **Open, documented**: fail-safe (no loss), repeatable denial of service for a single unwind; mitigation needs tolerance bands in `Params` (post-hackathon). |
| ATA creation allowed for arbitrary mints (rent leaves the measured set) | Medium | **Fixed**: only the user's canonical wSOL / quote accounts. |
| System transfer into a non-native spot account (token mode) | Medium | Moot: token mode disabled. |
| Token accounts with delegate / close authority not rejected | Medium | **Fixed**: both must be absent at Pre and Post. |
| Wallet-injected instructions (Lighthouse, tips) are rejected by the rigid frame | Medium | **Open, documented** (fail-safe; real compatibility limit). |
| Liquidatable accounts cannot be unwound | Medium | **Open, documented** as a product limitation. |
| Order `log_authority`, writable/signer flags, GTI/ATB binding not checked by the guard | Low | Accepted: Phoenix validates them at execution. |
| Receipt "measured" fields partly echo params | Low | Cosmetic; values are enforced equal. |
| Docs claimed things the code did not do (route binding, fee shown in receipt, SOL-only) | Info | Corrected below / in `ACCOUNTING.md`. |

Checked and found sound by the reviewer: top-level enforcement, single Pre/Single Post-last uniqueness and identical
account lists, versioned-tx / lookup-table handling, Hawkeye return-data spoofing resistance, trader binding, Ember
mapping, ATA derivation, Phoenix order parsing, integer arithmetic.

The review was by an AI reviewer reading the code; it is **not** an audit and found no issue by execution. Phoenix, Jupiter and
Hawkeye binaries were not re-reviewed.

## Residual risks (known, not mitigated)

1. **Unaudited code.** Guard, wire format and accounting model.
2. **Dependency semantics.** The guard reads Phoenix/Hawkeye/Ember fields and assumes Jupiter routes behave as their ix data
   says. A protocol upgrade can change meaning; the binaries tested are sha-pinned, but live programs can differ.
3. **Conservative false rejections.** Funding drift after review can reject a valid unwind (recovered by re-authorising).
   Fail-safe, not a loss.
4. **Stateless limits.** The cost bound is enforced as an absolute equity floor derived from the reviewed state; the user's
   effective limit shrinks by adverse drift (never widens without an explicit drift allowance).
5. **Eligibility.** Accounts with other positions, spot collateral inside Phoenix or liquidatable status are refused; those
   refusals are implemented but not exercised end-to-end.
6. **Scope.** Only SOL spot (native lamports across wallet + wSOL ATA + USDC ATA, 9 decimals) vs the SOL-PERP short reduction, through one
   pinned Jupiter route layout. Other assets, token mode, longs, increasing exposure and other route layouts are refused.
7. **Not covered by the guard:** market, funding, liquidation, oracle and basis risk of the remaining position; the SOL
   transaction fee; MEV/ordering before inclusion beyond the exact-state checks.
8. **Keys.** Devnet keys live only in `~/.heddle-keys/` (mode 600), never in the repo, bundles or logs. RPC keys are
   server-side only (Worker / Vercel env). The secret scan runs in the pre-commit/pre-push hooks and CI.
9. **Hosted sandbox.** Replay of committed evidence is read-only; any hosted execution runs in LiteSVM with disclosed
   state rewrites (canonical-USDC mapping in Ember's state). It never signs or sends anything to a cluster.

7a. **Dust griefing** and wallet-injected instructions can make the guard reject (see table).
7b. **Jupiter route-plan internals** (individual AMM hops and their remaining accounts) are not parsed; only the outcome is verified.

## Review log

* 2026-12-07/08: self-review during guard v1→v3 hardening.
* 2026-12-08: independent read-only AI review (table above); fixes landed in guard v4 (43,720 B), proof regenerated (37 scenarios, 14/14 attacks rejected), devnet upgraded.
* Final pre-handoff review: `MORNING-REVIEW.md`.

Report issues to the repository owner via GitHub.
