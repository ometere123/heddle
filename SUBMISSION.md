# Heddle — Nothing moves alone.

**Live product:** https://heddle-plum.vercel.app  ·  **Code:** https://github.com/ometere123/heddle  ·  **Devnet guard:** `3p6oKbkC3Ek9dstxLBxUMHZzNia34Dm7oo5Ty7ggYBdL`

_Built during the hackathon (Dec 2026). Open-source components used and disclosed: Phoenix Rise SDK (MIT), LiteSVM (MIT/Apache), Jupiter v6 / Orca Whirlpool / Phoenix Eternal, Ember, Hawkeye, Flight program binaries (read from mainnet, sha256-pinned in `fixtures/programs.lock.json`, executed locally; never modified)._

## The problem
Someone holding SOL spot against a Phoenix SOL-PERP short has to unwind both legs. Done as separate transactions, or as one
transaction whose IOC perp order partially fills, the transaction can "succeed" while the hedge is left half-open: **leg risk**.
A successful instruction is not a successful financial outcome.

## What Heddle does
One transaction: sell q SOL spot through Jupiter and reduce the matched short by q on Phoenix. An on-chain guard (`heddle-guard`, stateless Pre/Post
instruction pair) makes the transaction revert unless **all three** hold:
1. the exact authorised position changes happened (spot −q, perp +q, remaining exposure preserved);
2. at least the authorised USDC arrived in the wallet;
3. the combined unwind cost (paired spread + fees, measured as the change in total equity) stays under the authorised maximum.

## Three modes, kept separate in the app
- **Live** (`/live`): read-only mainnet portfolio discovery via `GET /api/portfolio`; hypothetical unwind exploration. Nothing is signed or sent.
- **Sandbox** (`/sandbox`): fresh execution. Each run builds a new transaction and executes it in LiteSVM against the real guard and real Jupiter / Whirlpool / Phoenix binaries, on a recorded state snapshot with isolated test funds. Inputs (quantity 200/400 lots, min proceeds, max cost, market condition) change the result. Sessions chain: the second action runs on the state the first produced. Reset starts over.
- **Proof** (`/proof`): reproducible comparison of A (separate txs), B (strong native-atomic baseline), C (Heddle) over 37 scenarios, including 14 frame attacks.

## Evidence (all reproducible from the repo)
- A/B/C: A 11 unauthorised commits; B 9; **C 0 unauthorised, 13/13 invalid scenarios correctly rejected, 14/14 bypass attempts rejected**. C is conservative: 2 of 10 valid cases are rejected when funding drifts after review (remedy: refreshed authorisation). Reported, not hidden.
- Guard v4: 43,720 B, sha256 `5e9133e2383eaccd4f0e6952894b6b3734c3c4624fb3b59f2927b02ad7718bba`, deployed to devnet (upgrade sig `EimiGAJoQ1jWGiMbusESTEVbqZEsStZy9GkyM6YCRHH9YPaFigTsg6ToczyoNxktFpD1mRXGwKThFvunLjW3fvJ`, slot 530719352; dump hash equals the built binary).
- Production smoke test (`GET /api/sandbox/selftest`, run on the deployed site): three genuine guard rejections (`CostBoundViolated`, `ProceedsBelowMinimum`, `PerpDeltaMismatch`), two fresh committed unwinds (400 lots, then 200 lots on the resulting state), reset.

## Honest scope
Heddle fixes **execution** leg risk. It does not remove market, funding, liquidation, basis, oracle or contract risk. No audit has been done (an internal adversarial review is in `docs/SECURITY.md`).
Sandbox transaction ids are LiteSVM signatures, not public-cluster signatures; there is no explorer link. Phoenix and Jupiter have no genuine devnet deployments we could use, so protocol binaries run locally and mainnet is read-only. `MAINNET_EXECUTION_ENABLED` is false and no mainnet transaction was ever signed. No users, traction or demand are claimed. No AI/LLM at runtime.

## Judge Q&A
- *Is this a replay?* No. `/sandbox` builds and executes a new transaction per click; the replay of recorded A/B/C runs is `/proof`.
- *Why Solana?* One atomic transaction with instruction-sysvar introspection and CPI-readable venue state is what makes "both legs or neither" enforceable.
- *Who signs?* A wallet `signMessage` authorises the sandbox operation (domain-separated terms, nonce, expiry); a disclosed sandbox key signs the LiteSVM tx. Never a mainnet tx; never keys or seed phrases.
- *What about real money?* Out of scope; see `docs/MAINNET.md` for the measured cost and the pre-mainnet checklist.

## Reproduce
`scripts/bootstrap-toolchain.sh && source ~/toolchain/env.sh`; `cd harness && cargo test --release`; `cd harness && cargo run --release --bin run_scenarios`; `cd web && pnpm i && pnpm build && pnpm test && pnpm e2e`. See `docs/SANDBOX.md`, `docs/SANDBOX-API.md`, `docs/PROOF.md`.

## Demo script (3 min)
1. `/` — the problem in one screen (15 s). 2. `/proof` — A/B/C table, the exposure-leak row (45 s). 3. `/sandbox` — guest session, 400 lots, run; show Committed + receipt (45 s). 4. Set max cost tiny, run: refused, nothing changed (30 s). 5. Choose the "thin book" market condition, run: refused (20 s). 6. Run 200 lots on the resulting state; reset (15 s). 7. `/live` — paste a public address, read-only (10 s).
