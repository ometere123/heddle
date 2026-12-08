# SANDBOX.md — export format for a Node LiteSVM executor

Provenance of everything below: `litesvm-local` (real mainnet protocol binaries, hash-pinned; the Jupiter route account state is a
read-only mainnet snapshot). Nothing was sent to any network. Regenerate (deterministic, ~10 s):

```
source ~/toolchain/env.sh
cd harness && cargo run --release --bin export_sandbox        # writes ../sandbox/{world,golden}.json, ../sandbox/conditions/*.json
cd harness && HEDDLE_FULL_REPLAY=1 cargo test --release --test export_roundtrip   # replays all 80 golden cases from the files
```

## Files
| file | size | content |
|---|---|---|
| `sandbox/world.json` | ~5.8 MB | base world (accounts only, no program binaries) + all recipes below |
| `sandbox/conditions/<id>.json` | 0.2 KB - 3.8 MB | sparse account diff vs the base world |
| `sandbox/golden.json` | ~90 KB | 80 measured cases (2 quantities x 8 conditions x 5 limit sets) |

All u64/i64 in `golden.json`/`world.json` numbers fit in 2^53 and are JSON numbers, EXCEPT `lamports`, `rentEpoch` (decimal strings),
`exposureBefore/After` (i128, decimal strings), `route.baseInAmountAtoms` (string).

## world.json
- `signer`: `address`, `secretKey64Base64` (64-byte ed25519 keypair). **PUBLIC TEST KEY** derived by the Phoenix localnet test crate
  (`rise-configurable-localnet-v1` / `actor:alice`); it holds nothing of value and must never be reused.
- `programs[]`: `{name, programId, loader, sha256, bytes, source}`. Load each ELF with `svm.addProgram(programId, elf)` (upgradeable loader, as the
  harness does). Protocol ELFs: mainnet binaries fetched read-only (`fixtures/programs.lock.json`; the web build already fetches them; verify sha256).
  `heddle_guard` = `programs/heddle-guard/target/deploy/heddle_guard.so` (guard v3, sha256 `5e9133e2…18bba`), NOT in the lock file.
  Programs/programdata/sysvars/the LiteSVM airdrop account are NOT in `accounts[]`.
- `clock`: `{slot, epochStartTimestamp, epoch, leaderScheduleEpoch, unixTimestamp}` — set with `svm.setClock(...)` after loading accounts
  (slot 100, unix 40; Whirlpool reward timestamp and the Jupiter ALTs were normalised for this clock). Other sysvars are LiteSVM defaults.
- `accounts[]`: `{address, owner, lamports(str), executable, rentEpoch(str), dataBase64}`; apply with `svm.setAccount`. Includes the
  Phoenix exchange, the user's trader/ATAs, Ember, the real-USDC canonical mint, the Whirlpool + tick arrays + mints and the Jupiter ALT accounts.
- `addresses`: user, trader, wsolAta, usdcAta, mints, guard, phoenix, hawkeye, globalConfig, perpAssetMap, `globalTraderIndex[]`,
  `activeTraderBuffer[]`, orderbook, spline, emberState, instructionsSysvar, whirlpool.
- `review`: measured at review time on the base world: `slot`, `spotBeforePostFee` (spot lamports of {wallet, wSOL ATA, USDC ATA} minus the 5,000 fee),
  `perpLots` (-750), `quoteBefore`, `equity` (A), `assetId`, `gtiCount`, `atbCount`.
- `quotes[]` per quantity (200, 400 lots): `out0` (USDC out), `cost0` (combined cost), `lastTick`, and `generous` limits.
- `limitRules`: how every limit set is derived (below). `guardAccountMetas[]`: account list of both Pre and Post (user signer, readonly rest).
- `route`: `setup[]`, `swap`, `cleanup` (instructions: programId, accounts[{pubkey,isSigner,isWritable}], dataBase64), `alts[]` (key + addresses; the
  ALT *accounts* are in `accounts[]`), `patch` recipe, `baseInAmountAtoms` (4 SOL = 400 lots).
- `phoenixOrder.templates["200"|"400"]`: SDK-built Phoenix reduce-only IOC market BUY (min_base_lots_to_fill = 0) with the generous price cap.
- `heddleAlt`: `key` (PDA `["heddle-alt"]` of the guard), `addresses[]` (identical for both quantities), `lamports`, `owner`, layout.

### Transaction recipe (guarded unwind) — v0 message, fee payer + only signer = `signer`
1. `SetComputeUnitLimit(1_000_000)` (`02 || u32 LE`)
2. Heddle **Pre**: program `guard`, accounts `guardAccountMetas`, data `0x00 || Params(164 B)` (layout in `crates/heddle-ix/src/lib.rs`; `golden.cases[].preDataBase64` is the exact expected bytes)
3. `route.setup[*]` with the System wrap Transfer patched
4. `route.swap` patched
5. `route.cleanup`
6. Phoenix order (template patched)
7. Heddle **Post**: same accounts, data `0x01`
Lookup tables: `route.alts[*]` + `heddleAlt`. Before sending: write the `heddleAlt` account (56-byte header then 32 B/address, see `heddleAlt.accountLayout`;
`deactivation_slot = u64::MAX`, `last_extended_slot = 0`), then `svm.expireBlockhash()` and use the fresh blockhash. Fee: 5,000 lamports, charged on success only in LiteSVM.

### Patch recipe for q lots (q in {200, 400}); in_amount = q * 10_000_000 atoms
- swap data (LE): `[8,16)` in_amount = in_amount; `[16,24)` quoted_out = 0; `[24,26)` slippage_bps = 0; byte 26 platform fee untouched.
  (Native min-out is off so every rejection is the guard's. A nonzero min-out = `quoted_out`, slippage 0 is also valid.) Confirmed: the guard accepts the 200-lot patch.
- setup: instruction index `route.patch.setupWrap.setupIndex` (System Transfer, data `02 00 00 00 || u64 LE`): new lamports = old + in_amount - baseInAmountAtoms.
- Phoenix order: take `templates["400"]`, set `u64 LE` lots at `phoenixOrder.patch.lotsU64LE` and price ticks `u64 LE` at `[11,19)` (option tag at byte 10 = 1). Verified identical to the builder output.

## Limit sets (Params derivation; q = lots, quote from `quotes[]`)
slack = floor(250_000 / (100 * q)); cap = lastTick + slack; valid_until = review.slot + 100_000; equity_before_max = review.equity; equity_after_min = review.equity - maxCost;
nonce 1; op 1; spot_mode 1; decimals 9; spot_sell_atoms = q*1e7; perp_reduce_lots = q; max_basis_bps 0; mints wSOL/USDC.
| set | rule |
|---|---|
| generous | minOut = out0 - 250_000; maxCost = cost0 + 250_000 |
| tight_min_out | minOut = out0 + 1 |
| tight_max_cost | maxCost = cost0 - 1 |
| expired | valid_until = review.slot - 1 |
| stale_spot | expected_spot_before += 1_000_000 |
Params are built from the BASE review state (before the condition), exactly like a user reviewing then landing later. Conditions are applied after.

## Conditions (`conditions/<id>.json`)
`{id, title, plain, params, events[], clock|null, removed[] (always empty), accounts[]}`: apply `accounts[]` over the base world with `setAccount`; if `clock` is
non-null set it (funding conditions advance the clock by ~1 h: slot jumps, hence `valid_until = slot + 100_000`). Derived by `scenarios::apply_event` on a
copy and diffing; base build asserted deterministic (`none` = empty diff). No other sysvar differs.
| id | event | measured effect (400 lots, generous) |
|---|---|---|
| none | - | commits |
| thin-book | 30 lots/tick | `PerpDeltaMismatch` (partial fill reverted) |
| no-perp-liquidity | book +10 ticks | `PerpDeltaMismatch` (zero fill) |
| pool-shift-adverse | pool -12 bps | `ProceedsBelowMinimum` |
| pool-shift-favourable | pool +12 bps | commits |
| funding-adverse | 1 h, index $62.50 | `CostBoundViolated` (known false rejection; see PROOF.md) |
| funding-favourable | 1 h, index $56.60 | `EquityAboveCeiling` (known conservative rejection) |
| extra-position | short 750 -> 900 | `StalePerpState`. The harness has no event producing `UnsupportedAccount`; none is claimed. |

## golden.json
`cases[]` id `<lots>-<condition>-<limitSet>`: `limits`, `preDataBase64`, `reviewed|before|after` = `{walletLamports?, usdcAtoms, perpLots, equityA}` measured by the harness
(`before` = at landing), `outcome` = `{ok, guardError, guardErrorCode, rawError, failingIx, computeUnits, feeLamports, txBytes, preRecord, receipt}` (field names = `heddle-ix` Receipt/PreRecord).
A faithful executor reproduces `preDataBase64`, `outcome` (incl. `computeUnits`), wallet lamports and USDC before/after exactly; perp/equity are cross-checkable through
`receipt.perpAfterLots/equityAfter` and `preRecord.perpLots/equity`. `harness/tests/export_roundtrip.rs` does exactly this from a fresh LiteSVM (all 80 cases with `HEDDLE_FULL_REPLAY=1`).

## Limits / caveats
- Compute units match only with the same LiteSVM/Agave version and default feature set (Rust: litesvm 0.16.0, `LiteSVM::new()`, `warp_to_slot(0)` before loading); check the npm package's pinned version.
- Programs must be added with the upgradeable loader (`addProgram`) to match CU; a different loader changes CU.
- The Jupiter route is a frozen quote (mainnet snapshot, 4 SOL). Other quantities only work by the patch above (verified for 200 and 400 lots); other routes are not supported.
- The test key is public: never use for anything real. No mainnet execution is involved.
