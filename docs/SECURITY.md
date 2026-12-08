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
| Missing/duplicate/misplaced guard instructions, second swap, limit order, non-reduce-only, price above bound, expired authorisation, lot mismatch, ceiling below equity | frame verification | 11/11 `bypass-*` scenarios |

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
6. **Scope.** Only SOL spot (native lamports across wallet + wSOL ATA + USDC ATA) vs SOL-PERP short reduction. Other assets,
   longs, increasing exposure and multi-hop/other-venue routes are unsupported.
7. **Not covered by the guard:** market, funding, liquidation, oracle and basis risk of the remaining position; the SOL
   transaction fee; MEV/ordering before inclusion beyond the exact-state checks.
8. **Keys.** Devnet keys live only in `~/.heddle-keys/` (mode 600), never in the repo, bundles or logs. RPC keys are
   server-side only (Worker / Vercel env). The secret scan runs in the pre-commit/pre-push hooks and CI.
9. **Hosted sandbox.** Replay of committed evidence is read-only; any hosted execution runs in LiteSVM with disclosed
   state rewrites (canonical-USDC mapping in Ember's state). It never signs or sends anything to a cluster.

## Review log

* 2026-12-07/08: self-review during guard v1→v3 hardening (frame checks, order binding, price bound, eligibility, cost floor).
* Final seven-perspective adversarial review: see `MORNING-REVIEW.md` §security (to be completed before handoff).

Report issues to the repository owner via GitHub.
