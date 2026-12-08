# Hackathon disclosures

Solana **Perps and Prediction Markets** hackathon (<https://hackathons.solana.com/hackathons/perps-and-prediction-markets>).
Submissions close **8 December 2026, 4:00pm ET (21:00 UTC)**. The submission itself is made by the owner.

## What was built during the hackathon

All code in this repository was written during the hackathon window: the guard program, the shared wire crate, the LiteSVM
harness and scenario suite, the evidence format, the web app, the Worker and CI. Git history shows it (single branch `main`,
author PAPITO). AI-assisted development was used; **no AI or LLM exists in any runtime path** and CI enforces that.

## Third-party components (disclosed)

| Component | Use | License |
|---|---|---|
| Phoenix Rise SDK crates (`phoenix-rise`, `-ix`, `-math`, `-litesvm-test`, 0.17.0) | decoding Hawkeye returns/accounts in the guard; LiteSVM exchange fixtures in the harness | MIT |
| Phoenix Eternal / Ember / Hawkeye / Flight / Flicker | **mainnet binaries** executed in LiteSVM; not modified (except the sandbox's disclosed Ember USDC-mint mapping state) | on-chain programs of Ellipsis Labs |
| Jupiter v6 + Orca Whirlpool | mainnet binaries and a read-only route quote (`api.jup.ag`, keyless) executed in LiteSVM | on-chain programs / public API |
| LiteSVM 0.16.0 | in-process Solana VM for tests and the hosted replay | MIT / Apache-2.0 |
| pinocchio, solana-* crates, Next.js, React, Playwright, wrangler | build/runtime libraries | MIT / Apache-2.0 |

Reference repositories studied (read-only) for integration patterns only; none is vendored.

## Honest scope

Heddle fixes **execution leg risk** for reducing a matched spot + perp hedge. It does not remove market, funding,
liquidation, basis, oracle or contract risk. Not audited. Mainnet execution disabled; devnet carries only the guard
(devnet has no Phoenix/Jupiter). No users, traction, partnerships or demand are claimed. Every proof record is labelled
`litesvm-local`, `devnet` or `mainnet-readonly-data`.
