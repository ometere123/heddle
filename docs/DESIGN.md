# DESIGN.md — Heddle's interaction language: **The Loom**

> Nothing moves alone.

This is the product-design source of truth. Every screen must trace back to a real financial fact
(an execution record in `evidence/`, a read-only mainnet datum, or a plainly labelled illustration).
Decoration that does not help someone *understand or verify* a financial outcome is cut.

## 1. Why a loom

A **heddle** is the loop on a loom that lifts a chosen set of warp threads *together*, so the shuttle
passes through them in one motion. A thread lifted alone leaves a flaw in the cloth.
Heddle does exactly that to a portfolio: the spot leg and the perp leg are threads; the heddle is the bar
that moves them together or not at all. **Leg risk is a snag in the cloth** — an unmatched thread —
and the product lets you *see and feel* it, then see the guard refuse to weave it.

What this buys us over a dashboard:

| Dashboard habit | Loom replacement |
|---|---|
| Table of positions | Two strands (spot, perp) hanging from one bar; net exposure is visible slack |
| "Confirm" button | **Hold-to-weave** — press and hold; release early and *nothing moves* (the product's promise, enacted) |
| Success toast | A **swatch** of cloth: even weave = correct outcome, snag = leaked exposure |
| Audit log link | The **Draft** (weaving-draft matrix): every scenario × lane, each cell is a swatch you can open, re-hash and verify |
| Tooltip about atomicity | **Cut the heddle**: split the bar, pull one leg alone, watch exposure appear |

## 2. Signature interactions (all must work with touch, mouse and keyboard)

1. **Hold-to-weave.** A full-width bar sits across both strands. Press & hold ≈ 900 ms (pointer, touch, or
   hold `Space`/`Enter`): the bar lowers and the same number of threads in *both* strands are drawn through in lockstep.
   Releasing early springs everything back and says "Nothing moved." Completing fires the action. Keyboard/AT users get an
   equivalent two-step *Arm → Confirm* (never a hold-only control). `navigator.vibrate` pulses on arm/complete where supported.
2. **Cut the heddle.** A toggle splits the bar into two independent bars (lane A: separate transactions). Pull the spot bar alone:
   the perp strand stays, unmatched threads turn madder-red and fray, and the exposure meter reads e.g. `+4.00 SOL naked long`.
   "Retie" restores the single bar. This is the 10-second explanation of leg risk.
3. **Sabotage tray.** Fault chips (partial fill, perp rejects, stale state, wrong amount, wrong account, bypass attempt …) taken
   **only from `evidence.scenarios`**. Arm one, then weave: the three lanes play their *recorded* outcomes side by side.
   Never invent a scenario that was not executed.
4. **Swatches (receipts).** Each lane result renders a small woven tile. Construction (deterministic, documented, re-derivable in the
   browser): a 12×12 plain-weave grid whose over/under pattern comes from `SHA-256(receipt hex ‖ scenario id ‖ lane)`; any
   `exposure_delta ≠ 0` adds red *floats* (snags) in the strands that moved alone. So **identity is a hash; outcome is visible flaw**.
5. **Verify.** In every receipt drawer, a "Check my work" button recomputes in the browser: the receipt bytes decode, the sha256 matches,
   `S_after = S_before − q`, `P_after = P_before + q·k`, `E_after = E_before`, `proceeds ≥ min`. Shows ✓/✗ per line. No server call.
6. **The Draft.** `/proof` is a weaving-draft grid: rows = scenarios (grouped), columns = A / B / C. Cell = swatch + verdict glyph.
   One glance shows A and B littered with snags where C is clean — and that C still *commits* the valid rows (no "reject everything" trick).

## 3. Visual identity

* **Palette — natural dyes, not neon.** Linen `#EFE8D8` (paper) · Walnut ink `#201A14` (text) · Indigo `#26337A` (spot thread) ·
  Madder `#B4432C` (perp thread, danger, snag) · Weld `#D8A21E` (caution, stale, mainnet-data chip) · Verdigris `#2F7A66` (committed / verified).
  Night-loom dark theme: `#14110E` ground with linen threads. Both themes must pass WCAG AA for text.
* **Type.** Display: *Fraunces* (variable serif, optical size). UI: *Instrument Sans* or *Inter Tight*. Numbers: *JetBrains Mono* / *IBM Plex Mono*
  with `font-variant-numeric: tabular-nums`. Self-host through `@fontsource-variable/*` (no runtime font CDN).
* **Surfaces.** Linen with a faint twill texture (CSS/SVG, < 2 KB). Running-stitch dashed dividers. Cards have a woven *selvedge* edge
  (CSS mask), never glassmorphism, never gradients-on-black, never neon glow. One accent colour per meaning, used consistently.
* **Motion.** Threads move on a 120–900 ms "pick" rhythm; cancel = spring back; refusal = a short *snag* shake then stillness.
  `prefers-reduced-motion`: no animation, state changes are announced in text (`aria-live`).
* **Iconography.** Drawn from the metaphor (thread, bar, knot, swatch). No generic crypto icons.

## 4. Provenance chips (always visible next to any data)

| Chip | Meaning | Colour |
|---|---|---|
| `ACTUAL EXECUTION · LiteSVM` | produced by running the real programs (Phoenix, Jupiter v6, Whirlpool, Heddle guard) in LiteSVM | verdigris |
| `RECORDED` | a replay of an actual execution record (never presented as live compute) | verdigris outline |
| `DEVNET` | on-chain data from Solana devnet (guard deployment) | indigo outline |
| `MAINNET DATA · READ-ONLY` | live mainnet read; no transaction can be signed | weld |
| `ILLUSTRATION` | simplified animation not backed by a run (only the home hero) | grey dashed |
| `SANDBOX` | resettable test portfolio, no real funds | linen/ink |

Never show a number without its chip nearby. Never call a replay "live". Mainnet signing is hard-disabled (`MAINNET_EXECUTION_ENABLED=false`).

## 5. Information architecture

* `/` **The Loom** — hero: "Nothing moves alone." + the cut/weave demo (illustration chip) + the one-sentence problem
  ("A successful transaction is not a successful outcome.") + three-lane explainer + CTAs *Try the sandbox* / *See the proof*.
* `/unwind` **Sandbox unwind** — auto-funded, resettable "Judge" portfolio (spot, short, net exposure, matched/unmatched).
  Choose size (¼ · ½ · close hedge — only sizes present in `evidence.setup.options`), optional sabotage, review card
  (before → after, fees, constraints, validity), hold-to-weave, three-lane result + receipt drawer. Reset button.
* `/proof` **The Draft** — matrix, methodology, reproduce commands, program hashes + addresses, raw JSON download, summary counts with scope note.
* `/receipt/[scenario]/[lane]` — permalink to one result (static, shareable), with Verify.
* `/live` **Read-only mainnet** — paste an address or connect a Wallet-Standard wallet (read-only) → real SOL + Phoenix SOL-PERP
  position, matched vs unmatched exposure, "what unwinding q would do" with a live Jupiter quote and Phoenix mark. A permanent banner:
  *Execution disabled on mainnet.*
* `/how` — transaction anatomy (the exact instruction list and allowlist), the invariant, why Solana, what Heddle does **not** fix
  (market, funding, liquidation, basis, oracle, contract risk), limitations, devnet deployment links.

## 6. Mobile first

Baseline 390×844 (also verify 360×740, 430×932, 768×1024, 1280×800, 1440×900). Single column; the hold bar is a **sticky bottom action bar**
in the thumb zone; the Draft scrolls horizontally with a sticky first column and opens a bottom sheet; tap targets ≥ 44 px; no hover-only
affordances; `viewport-fit=cover` + safe-area insets; no layout shift when fonts load; works offline for static evidence (nice to have).

## 7. Copy rules

Plain words first, jargon second (`lot`, `IOC`, `reduce-only` explained once, in context). State the outcome in the first line:
"Sold 4 SOL. The perp reduce failed. You are now 4 SOL long." / "Heddle refused: Phoenix filled 240 of 400 lots. Nothing moved."
Never "guaranteed", "risk-free", "safe" without scope. Always disclose: a failed transaction can still cost a network fee;
Heddle fixes **execution leg risk** and does not remove market, funding, liquidation, basis, oracle or smart-contract risk;
Heddle has **not been audited**. No invented users, volumes, TVL or testimonials — ever.

## 8. Technical stance

Next.js (App Router, strict TypeScript) on Vercel; static evidence under `/evidence/`; Node route handlers for read-only live data;
RPC chain Helius → OrbitFlare → public, keys only in server env; zod-validated inputs; per-IP rate limit; no unrestricted signing endpoint.
Plain CSS (variables + modules), SVG for threads (no heavy canvas/WebGL needed), minimal dependencies, Lighthouse-friendly.

## 9. Lessons taken from studying *Globe* (not copied)

Globe works because **concept, interaction, brand and tech are one thing**: the metaphor *is* the product, the signature interaction is
instantly legible, and the evidence is in the experience. We take the *method*, not the look: a single memorable object (the heddle bar),
an interaction that enacts the guarantee (hold-to-weave, cut-the-heddle), and proof that is part of the product (swatches you can re-hash).
No globe, no copied layout, colours, copy, code or branding.

## 10. M11 — the ONE journey (owner decision 2026-12-07; where it conflicts with §5 `/unwind`, this section wins)

The ordinary user flow is a single action: **"Reduce the matched portion of this position, deliver the approved USDC proceeds, preserve the
remaining SOL exposure I authorized, and respect my combined execution-cost limit."** Three complementary conditions, enforced on-chain by the guard:
**(1)** exact authorised individual position changes + remaining exposure, **(2)** minimum actual USDC received in the designated wallet account,
**(3)** maximum combined unwind cost (paired spread + trading fees, measured as the fall in USDC-denominated account equity — see `docs/ACCOUNTING.md`).
(1) establishes correctness, (3) acceptable economics; neither substitutes for the other. If (3) is not enforced in a given build the UI says
**"Not enforced"** with the reason — it never shows a frontend estimate as an enforced condition.

Five steps. On mobile: a vertical stepper, one screen/sheet per step, the sticky bottom bar holds the primary action (thumb zone).
1. **Confirm the linked strategy.** Two strands: the user's spot SOL and their Phoenix SOL-PERP short. The user *confirms the pairing*
   ("these are one strategy"). Copy states plainly: Heddle reduces only the matched component you confirm; it never assumes every holding and short
   belong together and never resizes your whole portfolio. Unsupported configurations (long perp, other positions or resting orders, isolated child
   account, spot collateral inside Phoenix) show "Not supported yet" + the specific reason; no action is offered.
2. **Choose the exact matched quantity** to reduce — only sizes present in `evidence.setup.options` (¼ · ½ · all matched), shown as SOL and Phoenix lots
   (0.01 SOL). Never a free-form number that cannot be represented.
3. **Review** — one card, *before → after*: spot SOL · perp SOL · **net SOL (unchanged)** · **Minimum USDC you will receive** · **Maximum combined
   unwind cost** (USDC and bps of the unwound notional) · venue collateral after · network fee (SOL; **excluded** from the USDC cost bound).
   Every number carries one of four tags: `ENFORCED ON-CHAIN` (the three limits and the final positions) · `ESTIMATE` (Jupiter quote, Phoenix price,
   expected cost) · `ACTUAL` (from the execution record) · `NOT ENFORCED`.
4. **Authorise** — hold-to-weave (keyboard: Arm → Confirm). Sandbox: replays the real recorded execution (`RECORDED`) or runs the real programs
   (`ACTUAL EXECUTION · LiteSVM`). Wallet signing only for sandbox/devnet; mainnet signing is hard-disabled.
5. **Receipt** — the same fields as step 3, with the actual result beside each limit ("Minimum USDC 580.00 → received 583.12 ✓", "Maximum cost 1.20 →
   actual 0.84 ✓", final positions, remaining venue collateral vs spendable USDC received vs network fee), the guard's receipt hash, the swatch,
   **Check my work** (recompute in the browser). A permanent "What Heddle does not remove" block: funding, basis, liquidation, market, oracle and smart-contract risk.

**Judge-only adversarial controls** (sabotage tray, attack scenarios, lane comparison) live on `/proof` and a clearly separated *Judge mode*; the ordinary
flow never injects faults and never shows lanes A/B. The comparison lanes are exactly three: **A** separate transactions · **B** the strongest native
alternative (bounded exact-quantity spot swap + reduce-only Phoenix order with a full-fill minimum, one transaction, sensible price limit) ·
**C** Heddle. A tie with B is an honest result and is displayed as a tie.

Numbers shown: USDC with 2 decimals (atoms available on tap), SOL with 4 decimals (lots 2). Bps with 1 decimal. Costs shown as *cost* (positive = paid).
No AI/LLM anywhere in the product: deterministic code only; no chat, no "AI" recommendations.
