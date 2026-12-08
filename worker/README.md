# heddle-edge (Cloudflare Worker)

Light read-only backend. No signing, no `sendTransaction`, no AI/LLM.

- `GET /v1/health`: provider availability as booleans only (never key values).
- `POST /v1/rpc`: single JSON-RPC object, allowlisted methods only: getBalance, getAccountInfo, getMultipleAccounts (<=100 keys), getTokenAccountsByOwner, getSlot, getLatestBlockhash, getMinimumBalanceForRentExemption, simulateTransaction (base64 only). Body <= 32 KiB. Batches rejected.
- Upstream chain with 8 s timeouts: Helius (`HELIUS_API_KEY`) -> OrbitFlare (`ORBITFLARE_API_KEY`) -> `https://api.mainnet-beta.solana.com`. The serving provider is reported in the `x-heddle-upstream` header. Keys are Worker secrets only.
- Rate limit: 60 requests/min per IP, **in memory per isolate** (not global across Cloudflare locations/isolates; a determined client can exceed it). Use a Cloudflare rate-limiting rule for a hard limit.
- CORS: `CORS_ORIGINS` var (comma-separated origins). Default `*` is for development; set the real origin before deploying.

## Test
    pnpm install && pnpm test && pnpm typecheck
    pnpm exec wrangler deploy --dry-run

## Deploy (owner, ~2 commands)
    export CLOUDFLARE_API_TOKEN=...   # or: pnpm exec wrangler login
    pnpm exec wrangler deploy
    pnpm exec wrangler secret put HELIUS_API_KEY     # optional
    pnpm exec wrangler secret put ORBITFLARE_API_KEY # optional
