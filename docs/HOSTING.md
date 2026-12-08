# HOSTING.md: evidence from the hosting experiments (2026-12-07/08)

Everything below was observed against real deployments or real local runs. Anything not observed is marked HYPOTHETICAL.

## 1. Hosted LiteSVM on Vercel (infra/smoke): PASS

- Project `heddle-smoke` (`prj_RnWyOZ1ZALGP8T79fPX3zXgotLfb`), Hobby plan, deployment `dpl_FUPWFidct46B8akLUV77DkUPEtbc`, production target, region iad1.
- URL (deployment): `https://heddle-smoke-mki6ndria-delealufejoel-4184s-projects.vercel.app` (`/api/litesvm`, `/api/programs`).
- Vercel Authentication was disabled on the project (`ssoProtection: null`) so the URL is meant to be public. NOT verified from an unauthenticated client: this sandbox cannot reach `*.vercel.app` (egress proxy), so all requests went through the Vercel MCP `web_fetch_vercel_url`, which authenticates as the account owner.
- Runtime observed: Node v22.23.5, Amazon Linux 2023, glibc 2.34, 2 vCPU, ~2.2 GB RAM visible, `AWS_REGION=us-east-1`. `litesvm@1.6.3` native addon (`litesvm-linux-x64-gnu`) loaded fine on glibc 2.34.

### `/api/litesvm` (3 requests, each landed on a fresh instance, i.e. cold)
- Loaded the compiled Heddle guard as it was at that deployment (42,472 B, sha256 `3261b715988ae37a00a47702f5d2f2d12e7972108b2a3152a3fa744ad07528bf`, guard v3 before the review hardening; the current guard is 43,720 B / `5e9133e2…`, params v3 build at commit f31f21e), airdropped to a fresh keypair, sent malformed data (`0xFF`). Guard rejected with custom error 6000 (`BadInstruction`), 35 CU, logs `invoke [1]` ... `failed: custom program error: 0x1770`.
- Cold: module load of litesvm+kit 181-189 ms, `new LiteSVM()` 42-56 ms, program load 1.2 ms, tx execute 3.5-3.6 ms, handler 120-150 ms. Server-side cold total (module + handler) about 300-340 ms. RSS 78 MB before, 96 MB after.
- No warm-instance hit was captured (three sequential requests all started new instances), so warm timings are UNMEASURED. With `reuse=1` on `/api/programs` a warm instance would keep the world in memory (HYPOTHETICAL, not exercised).

### `/api/programs` (all real protocol binaries)
- Build step fetched the 7 real mainnet binaries read-only (`getAccountInfo` on `api.mainnet-beta.solana.com`), 18,727,019 B, all 7 sha256 equal to `fixtures/programs.lock.json`, 0 failures, about 1 s total. Binaries are not committed.
- Loaded 7/7 into one LiteSVM (Phoenix Eternal/Ember/Hawkeye/Flight/Flicker, Jupiter v6, Orca Whirlpool): load sum 200 ms, read sum 129 ms, whole cold handler 594 ms, RSS 78 -> 180 MB. Each program executed a garbage-data call and returned its own error (`invoked: true` for all 7; e.g. Phoenix "Instruction data missing Phoenix discriminator", Whirlpool Anchor 101). This proves binaries load and execute, NOT that a Phoenix market flow works hosted (no exchange state was built).
- Bundle: 23.8 MB (guard function) and 41.6 MB (all binaries), far below the 250 MB limit. `includeFiles` picked up files created by the install/build commands. Both gnu and musl `.node` files (about 24 MB) are bundled, because file tracing includes both.
- Limits hit: none at runtime. Known from local runs: `LiteSVM.toBytes()` fails above 4 MiB (Whirlpool is 10.4 MB), so snapshot/restore of the full world is not possible; works with the 6 smaller programs. Not exercised on Vercel.

### What failed on the way, and the fix
- The Vercel MCP can only deliver inline files or SHA-1-referenced uploads (no CLI/token). The guard `.so` and lockfile are gitignored/binary, so they are shipped as gzip chunks of 2 KB under `assets/` and re-joined by `scripts/prepare.mjs` in the install command. A first single-blob upload failed with `sha1sum_mismatch` (transcription error); chunking with per-chunk digests fixed it.
- Default Vercel Authentication would have blocked public access; disabled via `update_project`. Default Node was 26.x; pinned 22.x.
- Redeploying requires re-sending ~40 KB of source through MCP; a git-connected project (below) removes that.

### Conclusion (proven vs hypothetical)
- PROVEN: native LiteSVM executes real SBF programs, including the Heddle guard and the real Phoenix/Jupiter/Whirlpool binaries, inside a free Hobby-plan Vercel Node function, cold start well under 1 s.
- NOT PROVEN: a hosted end-to-end "live re-run" of the A/B/C scenarios. That needs the Rise exchange account set (currently built by the Rust harness) exported as fixtures, loaded via `setAccount`, then the instruction sequence replayed. HYPOTHETICAL, not built. Public-internet reachability without owner auth is also unverified from here.
- Recommendation: keep committed evidence (`evidence/`) as the source of truth for the demo; treat the Vercel function as an optional "re-run the guard" probe. Delete or pause `heddle-smoke` after the hackathon.

## 2. Cloudflare Worker (worker/): code and tests PASS, deployment BLOCKED
- `pnpm test`: 9/9 vitest tests pass; `tsc --noEmit` clean; `wrangler deploy --dry-run` bundles (5.62 KiB, 2.16 KiB gzip).
- Deploy blocked three ways: no `CLOUDFLARE_API_TOKEN`/account id in this environment; `api.cloudflare.com` is not on the egress allowlist (proxy 403); the connected Cloudflare MCP has KV/D1/R2/Hyperdrive tools but no Worker upload tool. Owner action: see `worker/README.md` (`wrangler deploy`, then optional `wrangler secret put` for the two keys).
- Fallback if the Worker is never deployed: the frontend works from committed evidence and Vercel functions; RPC reads can go through Next route handlers.

## 3. CI (.github/workflows/ci.yml)
Jobs: `no-ai-runtime` (runs `infra/ci/no-ai-runtime.sh`, scans web/ worker/ infra/ harness/ crates/ programs/ fixtures/ manifests, lockfiles and sources for model-provider SDKs/endpoints; verified locally: passes on the tree, fails when a provider dependency is planted), `rust` (fmt, clippy, heddle-ix tests, Agave 4.4.2 install, `cargo build-sbf`, fetch_programs, harness tests, regenerate evidence and `git diff --exit-code evidence/`), `web` (only if `web/package.json` exists: typecheck, lint, test, build, Playwright), `worker`. Identity/secret policy stays in `policy.yml`.
Validated locally: YAML parses, scanner behaviour, worker tests. NOT validated: the Rust, web and Playwright jobs have not run on GitHub; the Agave installer host is blocked here; the evidence diff assumes `run_scenarios` output is deterministic (unconfirmed).
Actions are pinned by major tag (not SHA); workflow permissions are `contents: read`.

## 4. Vercel account facts
Hobby plan, user `2xPp5NGu3AtXCz1hF2JTpPOL`, team `team_zqLSqTEYuxYTP42pCCst09F3` (`delealufejoel-4184s-projects`), GitHub namespace `ometere123` connected (installation 132734650). A git-connected project for `ometere123/heddle` with root directory `web` looks feasible via `create_project` with `gitRepository` and `rootDirectory: "web"`; not attempted yet. No Helius/OrbitFlare keys exist in this session.

## Production configuration (2026-12-08)
- Set via the Vercel integration: `MAINNET_EXECUTION_ENABLED=false` (production, preview). No code path signs or sends a mainnet transaction regardless of this flag.
- Not set by Claude (secret values would have entered the conversation log): `HELIUS_API_KEY`, `ORBITFLARE_API_KEY`, `SESSION_SECRET`. Owner action listed in MORNING-REVIEW.md §1.3.
- Without `SESSION_SECRET` the sandbox session key is derived from `VERCEL_DEPLOYMENT_ID` so tokens work across instances of a deployment (`GET /api/sandbox/continuity`); with it, the key is secret. Off Vercel the key is random per process.
