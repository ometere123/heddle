# PROGRESS.md — Heddle

_Last updated: 2026-12-07 ~21:10 UTC. **Deadline: 2026-12-08 21:00 UTC (4:00pm ET).**_

## Exact next action
1. Feasibility spike (task #4): build the Rise LiteSVM exchange with REAL mainnet Phoenix binaries
   (`PHOENIX_MAINNET_BPF_PROGRAMS=1`, public mainnet RPC), then place a SOL-PERP reduce-only IOC order from a test trader,
   and read the position back via Hawkeye `ViewAsset` return data (CPI). Prove a Heddle guard program (pinocchio, `cargo build-sbf`)
   can snapshot → (Jupiter swap + Phoenix order) → verify in ONE tx inside LiteSVM.
2. In parallel: write `docs/RESEARCH.md`, `docs/COMPETITIVE.md` (clones available, see CLAUDE.md §4).

## Completed
- Environment inspected; git identity + hooks + secret scan + CI policy workflow written (`scripts/setup-git.sh`).
- Network allowlist extended (user-approved) for Solana/Helius/OrbitFlare/Jupiter/Phoenix/docs hosts; verified live.
- Agave/Solana CLI 4.4.2 + `cargo-build-sbf` installed (`~/toolchain`). Reference repos cloned.
- Official hackathon page read (deadline, judging, eligibility — see CLAUDE.md §0).

## Verified findings (primary sources, 2026-12-07)
- **Phoenix Rise**: crates.io `phoenix-rise` 0.17.0, `phoenix-rise-litesvm-test` 0.17.0, `phoenix-rise-ix`, `-accounts`, `-math`, `-types`, `-events` 0.17.0.
  npm `@ellipsis-labs/rise` 0.13.1. API base `https://perp-api.phoenix.trade` (`/v1/exchange/markets` → 404; correct route TBD, see SDK `PhoenixHttpClient`).
- `phoenix-rise-litesvm-test` **pins `litesvm = "=0.16.0"`** (latest litesvm is 0.18.3; npm `litesvm` 1.6.3). Rust integration tests must use 0.16.0.
- LiteSVM harness loads **real mainnet binaries** when `PHOENIX_MAINNET_BPF_PROGRAMS=1` (fetches Eternal, Ember, Hawkeye, Flight, Flicker via
  `PHOENIX_MAINNET_RPC_URL` / default `api.mainnet-beta.solana.com`; cached in `target/deploy/.cache`; disabled when `CI` is set) or from
  `RISE_SDK_LOCALNET_{ETERNAL,EMBER,HAWKEYE,FLIGHT}_SO`. `SdkLocalnetContext::builder(paths).extra_program(...)` loads a consumer program into the same VM.
- Hawkeye program `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj`: view instructions return Pod structs via return data
  (`ViewAssetReturn.base_lots: i64` signed position, `ViewMarginReturn`, funding, BBO, liquidation price). CPI helper `phoenix_rise::ix::cpi::hawkeye::ViewMargin`.
  → authoritative on-chain position read without hand-parsing GTI/ATB layouts.
- Rise on-chain examples use **pinocchio 0.9.3** (not Anchor); Anchor on crates.io is only `2.0.0-rc.*`. → Heddle program = pinocchio.
- Order results via CPI return data: `MatchingEngineCPIResponse` (base/quote lots in/out/posted) — ground truth for fills.
- **Jupiter Swap v2 `GET https://api.jup.ag/swap/v2/build`** works keyless (HTTP 200; ~5 req/window). Response keys: `computeBudgetInstructions`, `setupInstructions`,
  `swapInstruction` (program `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`, 46 accounts for SOL→USDC 0.5 SOL), `cleanupInstruction`, `otherInstructions`,
  `tipInstruction`, `addressesByLookupTableAddress` (2 ALTs), `blockhashWithMetadata`, `transactionVersion: 0`, `routePlan`, `otherAmountThreshold`. Raw instructions → composable.
- Hackathon: mainnet NOT required; submission needs ≥1 link; edits allowed until close.
- Env vars `HELIUS_API_KEY`/`ORBITFLARE_API_KEY`: **not set** in any of the user's 3 cloud environments (checked). Public RPC works; user must add vars to the `heddle` env for next session.

## Architecture decision (provisional, to be validated by spike)
Single v0 transaction: `[ComputeBudget, heddle::begin(snapshot), jupiter setup+swap(+cleanup), phoenix reduce-only IOC order, heddle::end(verify)]`.
`begin` reads spot token balance + Hawkeye `ViewAsset` (CPI) and stores a snapshot PDA bound to authority/market/op params; uses instructions-sysvar
introspection to require a matching `end` as the LAST instruction and an allowlist of programs in between. `end` re-reads, checks individual deltas
(S −q exactly; P +q exactly or authorized tolerance; no side flip; reduce-only) and the aggregate E invariant, emits a receipt event, closes the PDA.
Alternative (CPI wrapper) rejected for now: Jupiter's 46-account route + Phoenix accounts exceed CPI/tx limits more easily.

## Failed approaches
- (none yet)

## Outstanding tasks
See task list in session; mirrored here after each milestone.

## Completion matrix (PASS / FAIL / BLOCKED — evidence required)
| # | Condition | Status | Evidence |
|---|-----------|--------|----------|
| 1 | Solves established user problem | FAIL | not yet demonstrated |
| 2 | Core workflow end to end | FAIL | not started |
| 3 | Phoenix + Jupiter genuinely integrated & tested | FAIL | not started |
| 4 | Guarantee enforced on-chain | FAIL | not started |
| 5 | Successful tx achieves authorized changes | FAIL | not started |
| 6 | Incomplete execution cannot violate invariant | FAIL | not started |
| 7 | Competitive advantage reproducible | FAIL | not started |
| 8 | Usable without real funds | FAIL | not started |
| 9 | Live vs sandbox unmistakable | FAIL | not started |
| 10 | All visible features work | FAIL | not started |
| 11 | Assumptions documented | FAIL | not started |
| 12 | Automated tests pass | FAIL | not started |
| 13 | Browser testing | FAIL | not started |
| 14 | Mobile usability | FAIL | not started |
| 15 | Repo clean & reproducible | FAIL | not started |
| 16 | Deployment verified | FAIL | not started |
| 17 | Submission package ready | FAIL | not started |
| 18 | No fabricated claims | PASS (so far) | nothing claimed yet |
| 19 | No critical known security defect | FAIL | not reviewed |
| 20 | Final quality review cycle | FAIL | not started |

## External blockers
- **Cosmetic, non-blocking (user action, 3 taps):** remote still has branch `claude/pensive-clarke-wi4n8w`, which is GitHub's *default* branch because my
  first push landed in an empty repo. The proxy refuses `PATCH default_branch` and ref deletion ("settings writes not permitted"). User: GitHub → repo →
  Settings → Branches → change default to `main`, then delete the `claude/...` branch. All real work is on `main`.
- Helius/OrbitFlare keys not present (non-blocking; public RPC fallback works).
- Devnet funding: public airdrop endpoint untested; faucet.solana.com is blocked and needs GitHub login. Will test `requestAirdrop` on devnet, then report minimal manual step if needed.
