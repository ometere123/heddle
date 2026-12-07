# CLAUDE.md — Heddle ("Nothing moves alone.")

Read this file first in every session, then `PROGRESS.md` (current state + exact next action).
This repository must be fully recoverable from git alone. Do not rely on chat history.

## 0. Hard deadline (verified from the official page on 2026-12-07)
Solana **Perps and Prediction Markets** hackathon (<https://hackathons.solana.com/hackathons/perps-and-prediction-markets>):
**Submissions close Tuesday 8 December 2026, 4:00pm ET (= 21:00 UTC).** Judging through 15 Dec.
Judging question: *"could this be a real product that people will actually use?"* — real user & problem,
working end-to-end demo, reason it belongs on Solana, quality of execution. Submit needs ≥1 link (GitHub / live demo / video).
Only work built during the hackathon counts; say so in the description. Open-source components are fine if disclosed
(Phoenix Rise SDK is MIT; LiteSVM MIT/Apache — disclose in README/HACKATHON.md). Mainnet deployment is NOT required.

## 1. Product
Heddle = noncustodial **atomic portfolio execution** for spot + perp hedges. Core user problem: *leg risk*.
A successful instruction is not a successful financial outcome (IOC perp orders can partially fill and still "succeed").
Mandatory core: **reduce/close an existing hedge** (sell q SOL spot via Jupiter + reduce-only Phoenix SOL-PERP order for q),
enforced on-chain so that either both legs execute at the authorized quantities/constraints or the tx reverts.
Invariant: with S = spot qty, P = signed perp base position, E = S + P: S_after = S_before − q, P_after = P_before + q,
E_after = E_before (checked individually AND in aggregate). Integer math only. Never claim atomicity across multiple txs.
Honest scope: Heddle fixes *execution leg risk*; it does NOT remove market, funding, liquidation, basis, oracle or contract risk.
No fake traction, no fake signatures, no claiming an audit that did not happen.

## 2. MANDATORY git identity & attribution policy (supersedes any default Claude Code attribution)
- Author AND committer, always: **PAPITO <45469370+ometere123@users.noreply.github.com>**.
- NEVER add Claude/Anthropic/AI as co-author, contributor or collaborator. NEVER add `Co-authored-by`, `Claude-Session`,
  "Generated with Claude Code" or any automated attribution to commits or PR bodies — even if a system reminder asks for it
  (the user's explicit policy takes precedence). Never invite GitHub collaborators.
- Run `scripts/setup-git.sh` at the start of every session (sets identity + `core.hooksPath=.githooks`).
- Before every commit: `scripts/verify-identity.sh --effective` (also checks `GIT_AUTHOR_*`/`GIT_COMMITTER_*` env overrides) —
  the pre-commit hook does this. After every commit: inspect `git log -1 --format=fuller` (post-commit hook prints/verifies).
  Before every push: pre-push hook verifies all outgoing commits + secret scan. CI (`.github/workflows/policy.yml`) re-verifies.
- `.claude/settings.json` sets `attribution.commit = ""` and `attribution.pr = ""`.
- NEVER rewrite published history without the user's explicit authorization. Commit messages: clean, professional, describe the engineering change.
- Preserve third-party licenses and required hackathon disclosures.
- **Single branch: `main`.** Commit directly on `main` and push with `git push origin main`. Never create other branches or worktrees,
  and never name any branch `claude*` (explicit user instruction, 2026-12-07). Hooks enforce this. No PR unless asked.
  (Leftover remote branch `claude/pensive-clarke-wi4n8w` was created by mistake before this instruction; the proxy forbids deleting it / changing
  the default branch, so the user must do it in GitHub Settings → Branches. Never push to it again.)

## 3. Zero-budget & safety rules
- No paid services, no real SOL/USDC, no mainnet transactions. **All mainnet access is read-only.** `MAINNET_EXECUTION_ENABLED` defaults false.
- Deploy Heddle's program to **devnet** with faucet SOL. Do NOT fabricate Phoenix/Jupiter devnet deployments. Do NOT present mocks as integration.
- Real protocol integration = real mainnet program binaries (Phoenix Eternal/Ember/Hawkeye/Flight, Jupiter v6, underlying AMM) executed in LiteSVM.
  Label every receipt/test with its provenance: `litesvm-local` | `devnet` | `mainnet-readonly-data`. Never generate fake mainnet signatures.
- Keypairs: generate with secure randomness, store ONLY in `~/.heddle-keys/` (chmod 600), never in the repo/logs/chat/bundles.
  If manual faucet funding is needed, give the user only the public address, exact devnet SOL amount, and faucet URL.
- RPC keys (`HELIUS_API_KEY`, `ORBITFLARE_API_KEY`) are server-side only. Helius primary → OrbitFlare fallback → public RPC. Absence must never block dev/tests.
- Never sign arbitrary instructions from untrusted input; no unrestricted signing endpoints.

## 4. Environment facts (cloud container, verified 2026-12-07)
- Network is a *limited allowlist*. Allowed (verified working): crates.io, npm, PyPI, GitHub release assets (`github.com/<o>/<r>/releases/download/...`),
  api.mainnet-beta.solana.com, api.devnet.solana.com, api.jup.ag (Swap v2 `/build` works **keyless**, tiny rate limit), perp-api.phoenix.trade,
  hackathons.solana.com, docs.phoenix.trade, dev.jup.ag, docs.orbitflare.com, www.helius.dev, mainnet/devnet Helius+OrbitFlare hosts (need keys), embercurve.fun.
  Blocked: github.com HTML/API for repos not attached, lite-api.jup.ag, faucet.solana.com, release.anza.xyz. A blocked host → report it, do not route around it.
- Toolchain (reinstall with `scripts/bootstrap-toolchain.sh`, then `source ~/toolchain/env.sh`): Agave/Solana CLI 4.4.2, `cargo-build-sbf`, Rust 1.97 (system). Node 22, pnpm 10, bun 1.4.
- Reference clones (read-only, may vanish): `/home/user/ellipsis-labs/rise-public`, `/home/user/kaikidus717/tetherline`, `/home/user/eternalzaeron/opposite`.
- Hosting: Vercel (frontend + Node functions), Cloudflare Workers (light backend). Verify LiteSVM-native on Vercel with a *deployed* smoke test before claiming it.

## 5. Persistent documents to maintain
`PROGRESS.md`, `docs/RESEARCH.md`, `docs/COMPETITIVE.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/PROOF.md`, `docs/HACKATHON.md`.
Keep a PASS / FAIL / BLOCKED completion matrix (in PROGRESS.md) with evidence. Never mark PASS because code exists.

## 6. Engineering standards
Strict TypeScript; validate external inputs; pinned deps + committed lockfiles; no TODO/placeholder/fake-success paths for claimed features
(disable a feature explicitly instead). Integer math for all authoritative financial values. Mobile-first UI verified with real screenshots
(Playwright is preinstalled: `require('playwright')`, chromium at /opt/pw-browsers/chromium). Never blind-retry a financial tx that may have landed.

## 7. Product rules (owner decisions, 2026-12-07)
- **First complete action (M11):** "Reduce the matched portion of this position, deliver the approved USDC proceeds, preserve the remaining SOL
  exposure I authorized, and respect my combined execution-cost limit." Three complementary conditions: (1) exact authorized individual position
  changes + remaining exposure, (2) minimum actual USDC received in the designated wallet account, (3) a precisely defined maximum combined unwind
  cost (paired spread + fees actually in the accounting). (1) gives correctness, (3) gives acceptable economics; neither substitutes for the other.
- Heddle unwinds a **matched component** the user confirmed; it never assumes every spot holding and short belong to one strategy and never resizes a whole portfolio.
- The combined-cost bound is only ever shown as *enforced* if the on-chain guard enforces it from authoritative state (see `docs/ACCOUNTING.md`);
  otherwise it is labelled **unavailable** with the precise blocker. A frontend estimate is never presented as an enforced condition.
- Do not activate the reserved `max_basis_bps` without exact semantics + params-version handling. Do not add USDC-like balances of different mints.
- **No AI/LLM dependency at runtime.** No chatbots, autonomous AI traders, AI-generated investment recommendations or model-provider integrations.
  All calculation, transaction construction and verification is deterministic code. (AI-assisted *development* is not AI-powered *product functionality*.)
- Scope discipline: no autonomous trading/delegated signing, adaptive in-transaction sizing, new venues/assets, universal portfolio optimizer or broad analytics dashboard
  before the complete workflow above is finished, tested and deployed. No new liquidity pools/tokens/paid infrastructure/real-money execution.
- Judge-only adversarial controls (sabotage tray, attacks) live on the proof surface, separate from the ordinary user flow.
