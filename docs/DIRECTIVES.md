# DIRECTIVES.md — ledger of every instruction the owner has given

The owner asked (M09, M10) that **no message be skipped**. This file is the audit trail: every message sent to the
project, every requirement inside it, its current status and where the evidence lives. It is updated at every milestone
and finally cross-checked in `MORNING-REVIEW.md`.

* **Source IDs** — `M01`…`M10` are the genuine owner messages in chronological order (interruption markers and
  system-generated context summaries are not messages). The extracted text is kept outside the repo only because it is
  long; every requirement below is quoted/condensed from it.
* **Status** — `DONE` (built *and* evidenced) · `PARTIAL` · `TODO` · `BLOCKED` (external; reason + alternatives given).
  Nothing is `DONE` because code exists; it needs a test, log, URL or file named in *Evidence*.
* Last updated: see the footer line (kept current by the session that edits this file).

---

## M01 — opening message (four parts)

### M01-A  Mandatory git identity & attribution policy
| ID | Requirement | Status | Evidence / next action |
|---|---|---|---|
| A1 | Author **and** committer exactly `PAPITO <45469370+ometere123@users.noreply.github.com>` | DONE | `scripts/setup-git.sh`, `scripts/verify-identity.sh`, `.githooks/*`; `git log --format=fuller` |
| A2 | Never Claude/Anthropic/AI co-author, trailers, collaborators; no `Co-authored-by` / `Claude-Session` | DONE | `.githooks/commit-msg` rejects them; `.github/workflows/policy.yml` re-checks in CI. A harness reminder asked for a `Claude-Session:` trailer — **declined**, the owner's policy takes precedence |
| A3 | `attribution.commit=""`, `attribution.pr=""` merged into `.claude/settings.json` | DONE | `.claude/settings.json` |
| A4 | Policy persisted in `CLAUDE.md` | DONE | `CLAUDE.md` §2 |
| A5 | Verify effective identity (env overrides too) before every commit; inspect after every commit | DONE | pre-commit + post-commit hooks; run for every commit |
| A6 | Automated validation prevents non-compliant pushes | DONE | `.githooks/pre-push` (identity + secret scan), CI policy workflow |
| A7 | No history rewrite without authorisation | DONE | none performed |
| A8 | Preserve third-party licences + mandatory hackathon disclosures | PARTIAL | `THIRD_PARTY.md` + disclosure text to be completed (Phase 6) |

### M01-B  Zero-budget architecture revision (17 numbered requirements)
| ID | Requirement | Status | Evidence / next action |
|---|---|---|---|
| B1 | Deploy the real contract to devnet with faucet SOL | PARTIAL | Owner funded deployer (4.915 SOL left). First deploy attempt failed (`Max retries exceeded` — TPU/QUIC is not reachable through the egress proxy). Retry with `--use-rpc` after guard hardening; see PROGRESS.md |
| B2 | All dev wallets generated independently, kept outside git | DONE | `~/.heddle-keys/{deployer,demo-judge,adversary,heddle-guard-program}.json` (0600); only public keys are ever written to the repo |
| B3 | Official Phoenix Rise LiteSVM infra + real compatible binaries | DONE | `harness/` (phoenix-rise-litesvm-test 0.17.0, litesvm 0.16.0), `fixtures/programs.lock.json` |
| B4 | Investigate Jupiter + underlying liquidity locally | DONE | real Jupiter v6 + Orca Whirlpool executed in LiteSVM: `harness/src/jupiter.rs`, `harness/tests/guarded_unwind.rs` |
| B5 | Strongest genuine cross-protocol integration | DONE (core) | one v0 tx: Jupiter v6 → Whirlpool + Phoenix reduce-only IOC + Heddle guard; hardening + adversarial matrix in progress |
| B6 | Execute real Solana programs in the local runtime, not JS-only simulation | DONE | all of the above run as SBF binaries in LiteSVM |
| B7 | Real mainnet prices/market data via read-only endpoints | PARTIAL | fixture capture done (`fixtures/jupiter-route.json`, provenance `mainnet-readonly-data`); live read-only API routes in `web/` TODO |
| B8 | Judge sandbox: auto-funded, resettable portfolios | TODO | `web/` sandbox + evidence engine |
| B9 | Judges need no real SOL/USDC/wallet/blockchain knowledge | TODO | same |
| B10 | Reproducible integration tests, program addresses, signatures, evidence | PARTIAL | tests exist; evidence JSON + `docs/PROOF.md` TODO |
| B11 | Verify success, partial fills, failures, state preservation, adversarial conditions | TODO | `harness/tests/guard_scenarios.rs`, `run_scenarios` bin |
| B12 | Local / devnet / mainnet provenance explicit | PARTIAL | labels defined (`litesvm-local` · `devnet` · `mainnet-readonly-data`); UI + evidence schema carry them |
| B13 | Free hosting | TODO | Vercel (frontend + Node functions), Cloudflare Workers for light backend |
| B14 | No paid services / real capital | DONE | none used |
| B15 | Do not fabricate Phoenix/Jupiter devnet deployments | DONE | none created; documented as limitation |
| B16 | Do not present mocks as protocol integration | DONE | harness uses only real binaries; every receipt carries its provenance label |
| B17 | Mainnet-compatible architecture, no mainnet deployment now | PARTIAL | `docs/MAINNET.md` TODO (see M07-2) |

### M01-C  Infrastructure & environment update
| ID | Requirement | Status | Evidence / next action |
|---|---|---|---|
| C1 | Vercel for frontend, Cloudflare for backend | TODO | deploy in Phase 4 |
| C2 | Install Solana CLI/Agave, Rust/SBF, LiteSVM, Rise SDKs | DONE | `scripts/bootstrap-toolchain.sh`; Agave 4.4.2, Rust 1.97, `cargo-build-sbf` |
| C3 | Investigate Rise Rust v0.17.0 configurable LiteSVM builder; use it | DONE | `harness/src/world.rs` (`SdkLocalnetContext` builder, extra program, custom collateral/price) |
| C4 | Wallets generated, keypairs stored outside git | DONE | see B2 |
| C5 | Try legitimate devnet funding; else give address/amount/URL | DONE | owner funded 5 SOL to `7625sVAkYgNiPsk9Z78rgCrAvtmpTcEGoyGNdkKHhFEm` |
| C6 | Read `HELIUS_API_KEY`, `ORBITFLARE_API_KEY`, `SOLANA_NETWORK`, `MAINNET_EXECUTION_ENABLED`; Helius→OrbitFlare→public fallback; server-side only | PARTIAL | variables exist in the owner's `heddle` cloud environment but are **not injected into this running session** (checked repeatedly; only applied at session start/resume). Provider chain code + `.env.example` TODO in `web/`; absence never blocks dev/tests |
| C7 | Verify both provider connections without exposing credentials | BLOCKED | needs the variables in the process env — they are not present in this session. Code path + a no-secret-printing health check will be shipped; the first session that has the variables runs it (documented in MORNING-REVIEW) |
| C8 | Prove LiteSVM native runtime on Vercel by a *deployed* smoke test before claiming it | TODO | Phase 4 (`infra/smoke`) |
| C9 | No paid Cloudflare Containers / paid hosting / paid RPC | DONE | none activated |
| C10 | Publish reproducible LiteSVM tests + genuine tx evidence | PARTIAL | see B10 |
| C11 | "Do not ask me to install anything" | DONE | nothing asked |

### M01-D  Autonomous product engineering mandate §1–§25
| § | Requirement | Status | Evidence / next action |
|---|---|---|---|
| 1 | Build Heddle, "Nothing moves alone", atomic portfolio execution, Phoenix + Jupiter | IN PROGRESS | this repo |
| 2 | Autonomy: inspect env, install, research, build, test, commit, deploy | IN PROGRESS | ongoing |
| 3 | Research (hackathon, Rise, Jupiter, atomicity, v0/ALT, partial fills, margin, competitors, user needs) → `docs/RESEARCH.md` | PARTIAL | findings in `PROGRESS.md`; consolidated doc in progress |
| 4 | Competitive intelligence (Tetherline, Basis, Opposite, others) → `docs/COMPETITIVE.md` | PARTIAL | clones read earlier; written doc in progress |
| 5 | The user problem = leg risk; matched unwind; do not oversell hedging | DONE (framing) | `CLAUDE.md` §1; UI copy rules in `docs/DESIGN.md` |
| 6 | Product vision (connect → discover → exposure → pair → preview → authorise → execute → verify → receipt) | TODO | `web/` |
| 7A | Portfolio intelligence (wallets, balances, Phoenix positions, exposure, freshness, exact-vs-estimated) | TODO | `web/` live read-only mode |
| 7B | Open a paired hedge — or explicitly *disabled* | TODO | will be shown as clearly unavailable ("not in v1"), not faked |
| 7C | **Reduce an existing hedge (mandatory core)** | PARTIAL | on-chain core proven end-to-end in LiteSVM (`harness/tests/guarded_unwind.rs`); UI/TS builder TODO |
| 7D | Close a hedge (max matched qty, dust/lot handling, honest residuals) | TODO | guard supports lot-quantised closes; dust rules in harness + UI |
| 7E | Execution receipt derived from execution evidence | PARTIAL | on-chain `HDDLRCPT` 136-byte receipt (`sol_log_data`) emitted by guard; receipt UI TODO |
| 7F | Risk-free judge experience with 7 deterministic scenarios | TODO | scenario suite + `web/` |
| 8 | Invariant `E=S+P`, individual **and** aggregate checks, integer math, wSOL/rent/fees handled, account validation list, IOC ≠ full fill | PARTIAL | implemented in `programs/heddle-guard`; hardening (single reduce-only market order, price bound) in progress |
| 9 | Real Phoenix Rise + Jupiter Swap v2 `/build`, composable ixs, no managed tx | DONE (core) | `fixtures/jupiter-route.json` from `api.jup.ag/swap/v2/build` (keyless), replayed in guarded tx |
| 9b | Phoenix Flight builder fee evaluated | TODO | `docs/RESEARCH.md` (decision: evaluate, disclose, never prioritise) |
| 10 | Mainnet/devnet/wallet strategy; separate wallet identities; real-money disabled by default | PARTIAL | `MAINNET_EXECUTION_ENABLED` default false; env module TODO |
| 11 | Engineering standards (strict TS, validation, pinned deps, lockfiles, no TODO/fake paths, `.env.example`, secret detection) | PARTIAL | Rust side pinned+locked; `web/` TODO |
| 12 | Distinctive UI, mobile-first, real browser screenshots, fix cycles | TODO | `docs/DESIGN.md` brief written; build in progress |
| 13 | First-time visitor understands problem/solution; judge can experience then inspect | TODO | landing + proof pages |
| 14 | Comparative harness A (sequential) / B (atomic, unverified) / C (Heddle) with the 24 listed conditions, property/fuzz tests, metrics, published inputs/methodology/outputs | TODO | `harness/tests/guard_scenarios.rs`, `run_scenarios`, `docs/PROOF.md` |
| 15 | `docs/SECURITY.md` threat model + adversarial review; no audit claimed; scans | TODO | after hardening |
| 16 | Full test suite incl. browser/e2e/mobile/CI | TODO | |
| 17 | Public deployment verified | TODO | Vercel + Cloudflare |
| 18 | Business value, no fake traction, no token | TODO | `docs/HACKATHON.md`, `SUBMISSION.md` |
| 19 | Hackathon deliverables (README, architecture, repro, addresses, evidence, screenshots, walkthrough, pitch, video script, titles/descriptions) | TODO | |
| 20 | Dependency-ordered execution; feasibility first | DONE | spike proved Phoenix + Jupiter + guard in one tx |
| 21 | Persistent docs: CLAUDE, PROGRESS, RESEARCH, COMPETITIVE, ARCHITECTURE, SECURITY, PROOF, HACKATHON | PARTIAL | CLAUDE + PROGRESS exist; rest in progress |
| 22 | 20-point definition of done + PASS/FAIL/BLOCKED matrix | PARTIAL | matrix in `PROGRESS.md`, mirrored in `MORNING-REVIEW.md` |
| 23 | Final adversarial review from 7 perspectives | TODO | Phase 7 |
| 24 | Final delivery report | TODO | `MORNING-REVIEW.md` |

---

## M02 — "Check the heddle environment, the api key for helius is there, same as orbitflare"
| ID | Requirement | Status | Evidence |
|---|---|---|---|
| M02-1 | Check env for Helius + OrbitFlare keys | DONE (checked) / BLOCKED (use) | Checked: names configured by owner; values not injected into the running session. See C6/C7 |

## M03 — "Don't use branches and don't name any branch claude… all must be on main. Work autonomously… I allow anything that needs to be allowed."
| ID | Requirement | Status | Evidence |
|---|---|---|---|
| M03-1 | Only `main`; never any branch named `claude*`; no branch/worktree creation | DONE | `CLAUDE.md` §2; hooks block other branches; all commits on `main` |
| M03-2 | Work autonomously overnight | IN PROGRESS | — |

## M04 — "Check now the env should be there. Get back to work. If you need me to fund, tell me before I go."
| ID | Requirement | Status | Evidence |
|---|---|---|---|
| M04-1 | Re-check env | DONE (checked) | still not injected into this session (C7) |
| M04-2 | Give funding address before the owner sleeps | DONE | deployer address given; owner funded |

## M05 — "Funded 5 sol. You can take it up from here right? Can I go sleep?"
| ID | Requirement | Status | Evidence |
|---|---|---|---|
| M05-1 | Continue autonomously with the 5 devnet SOL | IN PROGRESS | balance 4.915 SOL; first deploy attempt failed (B1) |

## M06 — "Leave submission to me, just finish everything" + FINAL AUTONOMOUS COMPLETION MANDATE (§1–§16)
| § | Requirement | Status | Evidence / next action |
|---|---|---|---|
| 0 | **Do not submit the hackathon entry** | DONE (will hold) | submission is the owner's; I only prepare materials |
| 1 | Autonomous execution; don't restart; keep working functionality | IN PROGRESS | |
| 2 | Competitive standard: discover what competitors overlook; verifiable advantage | PARTIAL | `docs/COMPETITIVE.md` in progress; advantage = verified *portfolio outcome* across protocols, not "atomic" |
| 3 | Complete product: frontend, backend, wallet onboarding, Rise, Jupiter, accounting, tx construction, on-chain verification, paired hedge mgmt, previews, receipts, errors, sandbox, market data, **public devnet deployment**, reproducible tests, mobile+desktop. No dead buttons, fake stats/signatures, silent fallbacks | TODO | Phases 2–5 |
| 4 | Prove the advantage with real program execution: sequential vs atomic-unverified vs Heddle; partial fills, stale state, invalid accounts, wrong quantities, unauthorised changes, bound violations, bypass; also prove valid ops succeed; real Phoenix binaries + official LiteSVM; accurate Jupiter statement; publish logs/IDs/state changes | TODO (core proven) | `harness/tests/guard_scenarios.rs` + `evidence/` + `docs/PROOF.md` |
| 5 | Zero budget: Vercel + Cloudflare + Helius + OrbitFlare + devnet + LiteSVM + read-only mainnet; verify credentials without exposing; free alternative if hosted LiteSVM impossible, verified by deployment | PARTIAL | see C6–C8 |
| 6 | Extraordinary, distinctive, mobile-first UI; browser automation on the *deployed* app; defects fixed and re-inspected | TODO | `docs/DESIGN.md` |
| 7 | Judge experience: problem, why it matters, why existing approaches fail, difference, why Solana, risk-free try, independent verification; deterministic/resettable demo; clear provenance labels; no exaggeration | TODO | |
| 8 | Security & reliability review across 17 listed areas; no secrets; no real-money execution; no audit claim | TODO | `docs/SECURITY.md` |
| 9 | Unit, integration, program, property, adversarial, browser e2e, mobile, type, lint, build, security scans, deployment smoke; from a clean checkout; never weaken assertions | PARTIAL | Rust: 4 unit + harness tests exist; rest TODO |
| 10 | Deployment verified (frontend URL, backend API, env config, devnet program, tx evidence, judge demo, prod build, mobile, repo reproducibility, CI); final push to authorised repo; no visibility/ownership/access changes | TODO | |
| 11 | Git attribution policy (repeat of A1–A8) | DONE | see M01-A |
| 12 | `SUBMISSION.md` at repo root (21 listed fields); screenshots; demo video if genuinely recordable else exact recording script; short pitch; long technical explanation; anticipated judge Q&A; do not submit | TODO | Phase 6 |
| 13 | Final independent review from 7 perspectives; fix; retest; redeploy; re-verify | TODO | Phase 7 |
| 14 | Keep CLAUDE.md/PROGRESS.md current; regular recoverable git checkpoints; prioritise a pushed verified checkpoint near limits | IN PROGRESS | pushed checkpoints on `main` |
| 15 | `MORNING-REVIEW.md` (17 listed sections + PASS/FAIL/BLOCKED matrix with evidence) | TODO | Phase 6 |
| 16 | Final directive: finished only when the whole product, proof, deployments, security/usability review, reproducibility and submission pack are ready | IN PROGRESS | |

## M07 — Creative/competitive directive (Globe) + mainnet preparation
| ID | Requirement | Status | Evidence / next action |
|---|---|---|---|
| M07-1a | Study `shrooms08/globe` + its live app; do not copy interface/code/branding/globe | DONE | studied in a real Chromium after the owner approved the host; notes + screenshots kept in the session scratchpad; lessons go in `docs/COMPETITIVE.md` §Globe and `docs/DESIGN.md` |
| M07-1b | Distinct interaction language rooted in the financial problem (recognisable; atomicity *experienced*; evidence part of the product; memorable; retention) — no generic dashboard, no gimmicks | PARTIAL | concept **"The Loom"** written in `docs/DESIGN.md`; build in progress |
| M07-1c | Never sacrifice real protocol integration for spectacle | DONE (rule) | every visual is bound to real evidence records |
| M07-2 | After the final contract compiles: exact binary size, current **mainnet** rent-exemption, deployment fees, temp buffer funding, account init costs, minimum viable real-trade test capital → `docs/MAINNET.md` incl. migration procedure, SOL estimates, security prerequisites, env changes; no app rewrite; **do not deploy / enable mainnet** | TODO | after guard freeze; read-only RPC calls only |
| M07-3 | Do not enable mainnet execution without explicit authorisation | DONE (rule) | `MAINNET_EXECUTION_ENABLED` defaults false; UI hard-disables signing on mainnet |

## M08 — Branch complaint (screenshot of `claude/pensive-clarke-wi4n8w` as default) + "don't skip any of the messages"
| ID | Requirement | Status | Evidence / next action |
|---|---|---|---|
| M08-1 | Only `main` should exist; delete all other branches | **BLOCKED** | The remote branch was created by the harness's first push into an empty repo and GitHub made it the default branch. The sandbox's git proxy rejects `PATCH default_branch` and ref deletion with HTTP 403 ("Repository settings writes are not permitted through this proxy"). Attempted: REST `git/refs` DELETE, `git push --delete`, repo `PATCH`, branch rename — all 403. **Owner action (3 taps, GitHub mobile web):** repo → *Settings → Branches* → default branch ⇒ `main` → then *Branches* list → delete `claude/pensive-clarke-wi4n8w`. No code was ever pushed to it again; all work is on `main` |
| M08-2 | No branch merging | DONE | nothing merged; linear `main` |
| M08-3 | Cover every message | DONE | this file |

## M09 — "You can use 2 or 3 agents max… find a way to download a browser and use it to load the live URL"
| ID | Requirement | Status | Evidence / next action |
|---|---|---|---|
| M09-1 | ≤3 concurrent agents | DONE (rule) | agents never commit/push; I review and commit |
| M09-2 | Real browser to load the live URL | DONE (tooling) | Playwright + Chromium preinstalled (`/opt/pw-browsers/chromium`); already used to load the Globe app; will be used on the deployed Heddle URL at mobile + desktop viewports |

## M10 — "I sent 12–13 messages, ensure you cover all… good night for real. Be the best."
| ID | Requirement | Status | Evidence |
|---|---|---|---|
| M10-1 | Cover all messages | DONE | this ledger (10 genuine messages; M01 contains four distinct parts) |

---
_Ledger created 2026-12-07 ~21:55 UTC. Statuses are conservative: anything not evidenced above is not claimed._
