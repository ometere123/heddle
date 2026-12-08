# SANDBOX-API.md: hosted fresh-execution sandbox (agent T)

Typed contract: `web/lib/sandbox/contract.ts` (authoritative; this page explains it). All routes are `POST`, JSON in/out,
`Cache-Control: no-store`, Node runtime. 64-bit quantities are decimal strings. Provenance of every result: `litesvm-local`.

## What this is, in the words the UI must use
Each `/execute` builds a fresh Solana transaction (ComputeBudget, Heddle `Pre`, Jupiter v6 route through Orca Whirlpool,
Phoenix reduce-only IOC order, Heddle `Post`) and runs it inside LiteSVM on the server against the REAL Heddle guard binary and the REAL
Jupiter/Whirlpool/Phoenix mainnet binaries (sha256-pinned). Account state is a recorded snapshot (`mainnet-readonly-data` + local setup), not
a live cluster. `sandboxTxId` is a LiteSVM signature: there is no explorer for it, never link one.
A wallet `signMessage` signature authorises the sandbox operation only; the disclosed sandbox signer (public key in `disclosure.sandboxSigner`,
holds simulated funds only) signs the LiteSVM transaction. Guest mode needs no signature.

## Session model (no database)
`token` = `base64url(JSON payload) "." base64url(HMAC-SHA256)`, key = server env `SESSION_SECRET` (random per instance if unset: dev only).
Payload `{v, sid, baseWorld, wallet|null, ops[], nonce, exp}`. Each request replays `ops` (max 8) on the base world, so state is never trusted from the client.
`/execute` requires `opIndex === ops.length`; on commit OR revert the response carries a successor token with the attempt appended, which only accepts the next index.
Honest limit of a database-free design: re-sending an OLD token re-executes from that older state (a deterministic fork, same inputs give the same result and nothing accumulates
server-side), so replay protection means "an authorisation is bound to (session, opIndex, nonce, exact inputs)", not "a server remembers it was used". `/reset` returns a fresh session.
Tokens live 30 min, max 8 ops. Per-IP best-effort rate limit (30 req/min/instance, in memory, not a security boundary).

## Routes
- `POST /api/sandbox/session` `{ mode: "guest" | "wallet", wallet?: base58, baseWorld?: string }` -> `SessionResponse`
- `POST /api/sandbox/quote` `QuoteRequest` -> `QuoteResponse` (review numbers: final positions, expected proceeds, equity before, the three limits, authorisation message in wallet mode)
- `POST /api/sandbox/execute` `ExecuteRequest` -> `ExecuteResponse` (success and guard revert are both HTTP 200 with `outcome`; HTTP 4xx = request rejected before execution)
- `POST /api/sandbox/reset` `{ token }` -> `SessionResponse`

Errors: `{ ok:false, error:{ code, message } }` with `code` in `SandboxErrorCode`.

## Wallet authorisation message (domain `Heddle sandbox authorisation v1`)
```
Heddle sandbox authorisation v1
This signature authorises ONE simulated operation in the Heddle sandbox. It signs no transaction and moves no funds.
Session: <sessionId>
Operation index: <n>
Strategy: <strategyId>
Reduce quantity (lots): <lots>
Minimum USDC received (atoms): <min>
Maximum combined cost (atoms): <max>
Market condition: <conditionId>
Nonce: <nonce>
Expires at (unix ms): <expiresAt>
```
The UI signs `authorisation.message` (UTF-8) with `signMessage`, sends base64 signature + `nonce` + `expiresAt` in `/execute`. The server rebuilds the message
from the request and the session, verifies ed25519 (node:crypto) against the session's wallet, and rejects altered (`auth_mismatch`/`auth_invalid`),
expired (`auth_expired`) and replayed (opIndex) authorisations.

## Semantics (verified against the Rust harness: `web/tests/sandbox/golden.test.ts`, all 80 golden cases)
- **Review vs landing.** `/quote` measures the state as it is now (dry run via `simulateTransaction`: no state change). `conditionId` is the market event that happens AFTER review and BEFORE the
  transaction lands (`none`, `pool-shift-adverse|favourable`, `thin-book`, `no-perp-liquidity`, `funding-adverse|favourable`, `extra-position`); it is applied only at `/execute`. The Params the guard sees are
  built from the reviewed state, so a condition that moves state must be caught by the guard (`ProceedsBelowMinimum`, `CostBoundViolated`, `PerpDeltaMismatch`, `StalePerpState`, `EquityAboveCeiling`...).
- **Three user limits.** `minUsdcAtoms` (-> `quote_min_out_atoms`), `maxCostAtoms` (-> `equity_after_min = equity_before - maxCost`, `equity_before_max = equity_before`), and the perp price cap
  (`perpPriceLimitTicks`, derived: last review tick + 250 000 atoms of headroom; +30 ticks per earlier committed op). `suggested` = measured proceeds minus / cost plus 0.25 USDC of headroom (golden "generous").
- **Judge-only adversarial inputs** (`adversarial`): `expired` (valid_until_slot < clock) and `stale_spot` (reviewed spot off by 0.001 SOL). Keep them on the proof surface, not in the ordinary flow.
- **A reverted attempt** leaves the session's reviewed state intact (the condition applied only to that attempt) but still pays the 5 000-lamport network fee, as on a real cluster
  (`deltas.spotLamports == -5000`). The Rust harness' LiteSVM does not charge failed transactions; the npm LiteSVM does. Rent is pinned to the harness schedule (6960 lamports/byte).
- **Equity and venue positions** (perp lots, collateral, quote basis, funding, equity `A = W + C + Q + F`) are the guard's own Hawkeye-derived measurements: initial values from the recorded export,
  then each commit's `HDDLRCPT` receipt; `preRecord`/`receipt` are decoded from the real logs. Wallet/ATA lamports and USDC are read from the LiteSVM accounts.
- Supported quantities: 200 and 400 lots (templates in the export), strategy id `sol-hedge`; anything else is `unsupported_quantity` / `unsupported_account` (422).
- `sandboxTxId` is the LiteSVM signature (base58). `logs` are the full real program logs (about 100 lines).

## Deployment
Vercel (Node 22, Hobby): routes are `runtime = 'nodejs'`, `maxDuration = 60`. `litesvm` is a `serverExternalPackages` native addon; `outputFileTracingIncludes` ships `web/sandbox-data/**`
(traced bundle measured 63.8 MB of 250 MB: litesvm gnu+musl 24 MB, programs 18.7 MB, world 18 MB). `prebuild` runs `scripts/prepare-sandbox.mjs` (copies repo-root `sandbox/` -> `web/sandbox-data/world`;
needs "include source files outside of the Root Directory", on by default) and `scripts/fetch-programs.mjs` (read-only mainnet `getAccountInfo`, sha256-checked against `sandbox-data/programs.lock.json`;
a drifting binary is deleted and the build fails). The guard `.so` is committed at `web/sandbox-data/heddle_guard.so` (sha256 `5e9133e2...`, must equal the world export's pin).
Env: `SESSION_SECRET` (>= 16 chars; without it a random per-instance secret is used, so tokens do not survive another instance/cold start), optional `HEDDLE_MAINNET_RPC_URL` for the build.
Measured locally (`next start`, 2 vCPU container): cold `/session` 387 ms (engine load + world build), `/quote` 156 ms, `/execute` 105-126 ms (world replay about 92-118 ms, tx build ~1 ms, execution 2-5 ms);
peak RSS 476 MB. Every request rebuilds a fresh LiteSVM (about 90 ms, plus about 100 ms per replayed op, 8 ops max); only immutable inputs are cached across warm invocations.
NOT measured: a deployed Vercel run of this route (the earlier smoke test proved native LiteSVM and all 7 binaries load there).
