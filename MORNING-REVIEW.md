# MORNING-REVIEW — Heddle (read this first)

## 1. Blockers needing YOU (in order)
1. **Default branch is still `claude/pensive-clarke-wi4n8w`.** GitHub → Settings → Branches: set default to `main`, delete that branch (the proxy forbids me from doing it).
2. **Hackathon submission is yours** (closes 2026-12-08 21:00 UTC / 4pm ET). I did not and will not submit. Needs ≥1 link; use SUBMISSION.md.
3. **Three secrets in Vercel (Project → Settings → Environment Variables, Production), 1 minute.** I configured `MAINNET_EXECUTION_ENABLED=false` (production + preview) through the Vercel integration, but I did NOT copy `HELIUS_API_KEY` / `ORBITFLARE_API_KEY` or a new `SESSION_SECRET` into Vercel: the integration only accepts literal values in a tool call, which would have written the secrets into this conversation log, and the Vercel API host is blocked from my shell. Add them yourself (`HELIUS_API_KEY`, `ORBITFLARE_API_KEY` as Sensitive; `SESSION_SECRET` = `openssl rand -base64 48`), then redeploy. Until then production runs correctly on the public-RPC fallback (verified) and a deployment-derived session key (below).
4. Optional: deploy the Cloudflare Worker (`worker/README.md`; needs a Cloudflare token — api.cloudflare.com is blocked from my environment). The Vercel server-side RPC fallback is the working path today.

## 2. What is live (verified on https://heddle-plum.vercel.app, commit 54dc564+)
- `GET /api/portfolio` → real mainnet read-only data (provider "public" at the time of test); unavailable data is `null`, not 0.
- `GET /api/sandbox/selftest` on production: 3 guard rejections, 2 fresh commits, reset (see SUBMISSION.md).
- Frontend routes build and pass 18 Playwright checks locally (overflow on 6 routes × 2 viewports, guest sandbox flow, self-test, invalid address).

## 3. Status matrix
| Area | Status | Evidence |
|---|---|---|
| Guard v4 on devnet, hash == built binary | PASS | PROOF.md §6, slot 530719352 |
| A/B/C proof, 37 scenarios, 14/14 bypass rejected | PASS | `cargo test`, `evidence/` (regeneration differs only in `heddle_commit`) |
| Fresh sandbox execution (hosted, real binaries) | PASS (production) | selftest + 80 golden cases matching the Rust harness |
| Sandbox lifecycle in a browser | PASS locally; production browser run NOT done | my environment cannot reach *.vercel.app; only GET via Vercel MCP |
| Wallet Standard connect/disconnect | CODE ONLY / UNVERIFIED | no Phantom/Solflare available to me |
| signMessage authorisation (altered/expired/replayed rejected) | PASS in unit/engine tests; UNVERIFIED with a real wallet | `web/tests/sandbox` |
| Live page (dark-mode input, mobile) | PASS locally | `docs/screenshots/` |
| CI | Rust fmt/clippy scoped to harness, e2e specs added, evidence diff normalised; re-run result: check GitHub (I cannot read logs) | commit d90b8a7 |
| Cloudflare Worker | BLOCKED (owner token) | `worker/` tests pass |
| Independent audit | NOT DONE | no audit claim anywhere |
| Real users / traction | NONE claimed | — |

## 3b. Session continuity (verified on production, commit 39dd08d)
Previously, without `SESSION_SECRET`, every server instance used a random key, so a token minted on one instance was rejected by another (a real defect). Fix: without the env var the key is derived from `VERCEL_DEPLOYMENT_ID`, shared by all instances of a deployment (`secretMode: "deployment-derived"` is reported by `/api/sandbox/continuity`). Sessions are stateless replays, so this is sufficient for a simulation, but the derived key is not confidential: set `SESSION_SECRET` for a real one. Verified: step 1 committed 400 lots, step 2 continued that token and committed 200 lots on the resulting state. Both requests happened to hit the same instance (`8a0d30a1`), so continuity across *different* instances is by construction (stateless, shared key), **not directly observed**.
Authenticated RPC providers (Helius / OrbitFlare) are therefore NOT yet verified in production; only the public fallback is.

## 4. Known limits (stated honestly)
Two valid unwinds are rejected when funding drifts (conservative); replay protection in the database-free session design is "bound to session/op/nonce/inputs", not a server memory; sandbox limited to 200/400 lots on one frozen 4-SOL route; LiteSVM is not a live cluster; Phoenix devnet/Jupiter devnet genuine deployments not used; only Phoenix trader PDA 0 read by `/api/portfolio`.
Guard sources are intentionally not `cargo fmt`-ed: formatting changes the SBF hash that is pinned to the devnet deployment.

## 5. Reproduction and further reading
SUBMISSION.md (pitch, Q&A, demo script), README.md, docs/{PROOF,SECURITY,ARCHITECTURE,ACCOUNTING,SANDBOX,SANDBOX-API,MAINNET,HOSTING,USABILITY,DIRECTIVES,DESIGN}.md.
Constraints kept: zero spend, no AI at runtime, no mainnet transaction, PAPITO-only authorship, no extra collaborators.
