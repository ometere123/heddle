# Mainnet preparation (read-only; nothing here was executed on mainnet)

**Status: not deployed, not enabled.** `MAINNET_EXECUTION_ENABLED` defaults to `false`; no mainnet transaction has been
signed or sent by this project, and none will be without the owner's explicit authorisation. Every number below was read
from public mainnet RPC (`getMinimumBalanceForRentExemption`, `getAccountInfo`) on 2026-12-08, slot ≈ 478,869,108.
Mainnet deployment is **not** a hackathon requirement.

## What would be deployed

| | |
|---|---|
| Program | `heddle-guard` (stateless Pre/Post verifier; no PDA, no rent-bearing state of its own) |
| Binary | 42,472 bytes, sha256 `3261b715988ae37a00a47702f5d2f2d12e7972108b2a3152a3fa744ad07528bf` (identical on devnet) |
| Program id | `3p6oKbkC3Ek9dstxLBxUMHZzNia34Dm7oo5Ty7ggYBdL` — currently **unused on mainnet** (`getAccountInfo` → `null`) |
| Upgrade authority | hackathon deployer key (devnet only). Mainnet would need a fresh, owner-held authority (ideally a multisig, then revoked after review) |

## Cost (read from mainnet, lamports)

| Item | Lamports | SOL |
|---|---|---|
| ProgramData account, 45 + 42,472 = 42,517 bytes, rent-exempt | 216,636,600 | 0.2166 |
| Program account, 36 bytes | 833,120 | 0.0008 |
| Upload buffer (42,472 bytes + header), refundable when deployment completes | ≈ 216,408,000 | ≈ 0.2164 (temporary) |
| Deployment signatures: ≈ 45 write transactions + deploy, 5,000 per signature | ≈ 230,000 | ≈ 0.0002 |
| **Peak SOL needed on the deployer** (buffer + program + fees) | ≈ 433,700,000 | **≈ 0.434** |
| **Net SOL locked afterwards** (ProgramData + program) | ≈ 217,470,000 | ≈ 0.2175 |
| Associated token account, 165 bytes (per user, only if missing) | 1,488,440 | 0.0015 |

Closing the program would return the ProgramData rent. Priority fees were 0 for all sampled recent slots; a landing-fee
budget of a few thousand lamports per transaction is plenty at the time of writing and must be re-read at deployment.

## Per-unwind runtime cost (measured in LiteSVM, not on mainnet)

* Compute: ≈ 206k CU median for the guarded transaction (≈ 96k of it is the guard); request 1,000,000 CU limit as the
  harness does, or tune after a measured run.
* Size: 942 bytes with Jupiter's lookup tables plus one Heddle table; limit 1,232.
* Fees: one signature (5,000 lamports) plus any priority fee; no extra transaction (lane A needs two).

## Pre-mainnet checklist (all open)

1. Independent audit of the guard and of the accounting model — **none has happened**; see `docs/SECURITY.md`.
2. Re-pin Phoenix / Ember / Hawkeye / Jupiter program hashes against what is live on the day (`fixtures/programs.lock.json`
   shows the hashes tested); a Phoenix upgrade can change the meaning of the fields the guard reads.
3. Replay the A/B/C suite against a fresh mainnet snapshot and several route sizes (only 4 SOL via Whirlpool is covered).
4. Test with the smallest possible real position on a fresh wallet — **only with the owner's explicit approval and funds**.
5. Decide upgrade-authority custody; publish the verified build (`solana-verify`-style reproducible build) and the hash.
6. Keep `MAINNET_EXECUTION_ENABLED=false` in all hosted environments until the owner flips it deliberately.

## Test capital

The project needs **no** mainnet capital for the hackathon: devnet deployment (done) and the LiteSVM proof use zero real
funds. A real-money pilot is a post-hackathon decision for the owner; this document deliberately proposes no amount.
