# PROGRESS.md — Heddle ("Nothing moves alone.")

_Last updated: 2026-12-08 ~05:30 UTC. **Deadline: 2026-12-08 21:00 UTC (4:00pm ET).** Submission is the owner's; never done by Claude._

## State in one paragraph
The financial mechanism is finished, proven and published: guard v3 (stateless Pre/Post, 42,472 B, sha256 `3261b715…528bf`)
enforces exact position changes, minimum USDC received and a maximum combined unwind cost; the A/B/C comparative suite
(34 scenarios) runs the real Jupiter v6 / Whirlpool / Phoenix Eternal+Ember+Hawkeye binaries in LiteSVM and is asserted by
`cd harness && cargo test`. The guard is deployed on devnet (bytes verified equal to the evidence hash). What remains is the
product surface (frontend + hosted evidence-replay/sandbox on Vercel + Cloudflare), CI, security review and submission material.

## Exact next actions (in order)
1. Resume agents: frontend F (`web/`, journey + Proof/Compare views from `evidence/evidence.json`), infra I (`infra/smoke`, deployed LiteSVM test).
2. Refreshed-authorisation path for the two valid executions rejected by funding drift (harness scenarios + UI copy).
3. Cloudflare Worker (RPC chain Helius → OrbitFlare → public, keys server-side) and Vercel deployment of `web/`; Playwright on the deployed URL.
4. Financial CI workflow (cargo test + sbf hash check + no-AI-runtime check), SECURITY.md review, MAINNET.md, README, SUBMISSION.md, MORNING-REVIEW.md.

## Environment facts (verified 2026-12-08)
- `HELIUS_API_KEY` set; Helius mainnet + devnet RPC answer (HTTP 200). `ORBITFLARE_API_KEY` set; OrbitFlare **devnet** answers, OrbitFlare **mainnet host is refused by the egress allowlist** (reported, not bypassed). Public mainnet/devnet RPC work. Chain: Helius → OrbitFlare → public.
- Keypairs present in `~/.heddle-keys/` (deployer, demo-judge, adversary, heddle-guard-program), mode 600; not regenerated. Deployer devnet balance ≈ 4.89 SOL.
- Devnet deploy (guard v3): program `3p6oKbkC3Ek9dstxLBxUMHZzNia34Dm7oo5Ty7ggYBdL`, slot 530713106, tx `38vbMsNJ…3ESawr`, `solana program dump` sha256 == evidence hash. Used `--use-rpc`.
- Toolchain: `scripts/bootstrap-toolchain.sh`; Rust 1.97, Agave 4.4.2, `cargo-build-sbf`.

## Completed (with evidence)
| Item | Evidence |
|---|---|
| Git identity/attribution policy, hooks, CI policy workflow | `scripts/*`, `.githooks/`, `.github/workflows/policy.yml`; all commits PAPITO-only |
| Guard v1→v3 (frame verification, exact legs, price bound, combined-cost equity floor/ceiling, receipt v2) | `programs/heddle-guard`, `crates/heddle-ix`; `harness/tests/guarded_unwind.rs` |
| Accounting spec validated against real binaries | `docs/ACCOUNTING.md`, `harness/tests/accounting.rs` (4 tests) |
| Comparative proof A/B/C, 34 scenarios, 11/11 frame attacks rejected, guard-vs-host cross-check (25 readings) | `docs/PROOF.md`, `evidence/`, `harness/tests/scenarios.rs` (deterministic regeneration) |
| Devnet deployment of the frozen guard | `docs/PROOF.md` §6 |
| Directives ledger M01–M11, design (one 5-step journey) | `docs/DIRECTIVES.md`, `docs/DESIGN.md` |

## Completion matrix (PASS / FAIL / BLOCKED — evidence required)
| # | Condition | Status | Evidence / what is missing |
|---|-----------|--------|----------|
| 1 | Solves established user problem (leg risk of unwinding a spot+perp hedge) | PASS | scenarios `perp-partial-fill`, `perp-no-fill`: separate txs leave an exposure leak; documented in PROOF.md |
| 2 | Core workflow end to end | PASS (litesvm-local) | `guarded_unwind.rs`; UI end-to-end tracked in #10/#13 |
| 3 | Phoenix + Jupiter genuinely integrated & tested | PASS (litesvm-local) | real mainnet binaries, sha-pinned `fixtures/programs.lock.json`; one 4-SOL Whirlpool route |
| 4 | Guarantee enforced on-chain | PASS | guard program; 11/11 bypass attempts rejected |
| 5 | Successful tx achieves authorised changes | PASS | receipts; exact-delta checks; cross-check test |
| 6 | Incomplete execution cannot violate invariant | PASS | C: 0 unauthorised commits in 13 invalid scenarios |
| 7 | Competitive advantage reproducible and honest | PASS | PROOF.md incl. ties and Heddle's 2 false rejections + cost in CU/bytes |
| 8 | Usable without real funds | FAIL | hosted sandbox/replay not deployed yet |
| 9 | Live vs sandbox unmistakable | FAIL | UI pending |
| 10 | All visible features work | FAIL | UI pending |
| 11 | Assumptions documented | PASS (partial docs pending) | ACCOUNTING.md, PROOF.md; SECURITY/ARCHITECTURE/HACKATHON pending |
| 12 | Automated tests pass | PASS locally; CI FAIL | `cargo test` green (accounting 4, guarded 1, basics 1, scenarios 1); financial CI workflow pending |
| 13 | Browser testing | FAIL | pending deployed URL |
| 14 | Mobile usability | FAIL | pending |
| 15 | Repo clean & reproducible from clean checkout | FAIL | clean-checkout run pending |
| 16 | Deployment verified | FAIL | devnet program PASS; Vercel/Cloudflare pending |
| 17 | Submission package ready | FAIL | pending |
| 18 | No fabricated claims | PASS | provenance labels on every record; no mainnet txs |
| 19 | No critical known security defect | FAIL | review pending (no audit claimed) |
| 20 | Final quality review cycle | FAIL | pending |

## Known limits (stated, not hidden)
- Guard rejects two *valid* executions when funding drifts after review (adverse → `CostBoundViolated`, favourable → `EquityAboveCeiling`); remedy is a refreshed authorisation (see DIRECTIVES M11).
- Accounts outside the eligibility model are refused; not exercised end-to-end.
- One route/market in the proof; LiteSVM is not a live cluster. No audit.

## External blockers (owner action)
- Default branch of the GitHub repo is the leftover `claude/pensive-clarke-wi4n8w`; the proxy forbids changing it or deleting the branch. Owner: Settings → Branches → default `main`, delete that branch.
- OrbitFlare mainnet host not reachable through this environment's allowlist (Helius + public RPC cover it).
