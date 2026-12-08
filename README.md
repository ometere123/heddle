# Heddle — *Nothing moves alone.*

Noncustodial **atomic portfolio execution** for a spot + perp hedge on Solana.

**The problem.** You hold SOL and a SOL-PERP short against it. To reduce the hedge you must sell some spot *and* buy back
the same size of the short. Done as two transactions, one can land without the other. Done in one transaction, "success"
only means each instruction returned `Ok` — a reduce-only IOC order can fill 40 lots of 400 and still succeed, leaving you
exposed, and neither venue can enforce a limit on the **combined** cost of the two legs.

**What Heddle does.** One transaction carries your authorisation and an on-chain guard (`heddle-guard`, 42,472 bytes,
stateless). After the Jupiter swap and the Phoenix reduce-only order, the guard re-reads the live accounts and reverts
unless all three conditions you approved hold:

1. **Exact position changes** — spot falls by exactly *q*, the perp rises by exactly *q*, net exposure unchanged;
2. **Minimum USDC received** in your wallet;
3. **Maximum combined unwind cost** — your USDC equity (wallet + Phoenix collateral + position basis + funding) may not fall
   by more than your limit.

It fixes *execution leg risk*. It does **not** remove market, funding, liquidation, basis, oracle or contract risk, and it is
**unaudited**. See `docs/ACCOUNTING.md`, `docs/SECURITY.md`.

## What is proven (all reproducible, zero real funds)

The same intent runs in three lanes against the **real mainnet binaries** of Jupiter v6, Orca Whirlpool and Phoenix
(Eternal, Ember, Hawkeye) inside LiteSVM: **A** separate transactions, **B** one atomic transaction with the strongest native
per-leg limits, **C** Heddle. 34 scenarios (23 like-for-like, 11 attacks on the guard itself):

| | valid unwinds completed | unauthorised outcomes committed |
|---|---|---|
| A separate txs | 9 / 10 | 11 |
| B native atomic | 9–10 / 10 | 9–10 |
| **C Heddle** | 8 / 10 | **0** |

Honest reading: a careful atomic transaction (B) already stops partial fills and ties Heddle on ordinary cases; Heddle adds the
combined-cost bound, binding to the reviewed state and exact quantities, and protection against injected instructions. It
costs ≈ 96k extra compute units and ≈ 230 bytes, and wrongly rejects 2 valid executions when funding drifts after review
(recovered by a refreshed authorisation). Details, every scenario and the limits: **`docs/PROOF.md`**.

Devnet: guard at `3p6oKbkC3Ek9dstxLBxUMHZzNia34Dm7oo5Ty7ggYBdL` (bytes verified equal to the evidence hash). Devnet has no
Phoenix or Jupiter, so unwinds run in the LiteSVM replay. Mainnet execution is disabled.

## Run it

```bash
scripts/bootstrap-toolchain.sh && source ~/toolchain/env.sh
cd programs/heddle-guard && cargo build-sbf          # guard → target/deploy/heddle_guard.so
cd ../../harness && cargo test                       # accounting, guarded unwind, refresh, 34 scenarios (~2 min)
cargo run --bin run_scenarios                        # regenerates ../evidence
cd ../web && pnpm install && pnpm dev                # the app (reads ../evidence)
```

## Repository map

`programs/heddle-guard` on-chain verifier · `crates/heddle-ix` wire format · `harness` real-binary LiteSVM proof ·
`evidence` generated proof · `web` the app · `worker` RPC proxy (keys server-side) · `infra` hosting smoke test + CI ·
`docs` accounting, proof, architecture, security, hosting, mainnet prep, hackathon disclosures, usability script.

## Rules this repo keeps

No AI/LLM at runtime (CI-enforced). No mainnet transactions; mainnet access is read-only. Every record is labelled
`litesvm-local`, `devnet` or `mainnet-readonly-data`. Built during the Solana Perps & Prediction Markets hackathon; open-source
components disclosed in `docs/HACKATHON.md`. No traction, users or audits are claimed.
