# Usability test script (5 participants, ~15 minutes each)

**Status: script only.** No sessions have been run. This project has no interview data, no user quotes and no demand
numbers, and none must be implied anywhere. Run it only with real people, record their words verbatim, and publish
nothing that was not observed.

## Who
People who hold SOL spot and have used (or understand) a perp short as a hedge. Exclude anyone on the team.

## Setup
Deployed Heddle app on a phone (their own if possible). Replay/sandbox mode only; no wallet connection, no funds.
Say once: *"This is a prototype with replayed results. Nothing is real money. Think aloud."* Do not explain the product.

## Tasks (observe, do not help)
1. *Before touching anything:* "What do you think this does?" (record first words).
2. Find the matched hedge and start reducing it. Can they tell which spot amount and which short are being unwound together?
3. Choose a quantity, then say what you expect to end up holding, in SOL and in USDC.
4. Find the three limits (exact positions, minimum USDC, maximum cost). Say in your own words what the cost limit protects.
5. Spot the labels *Enforced on-chain*, *Estimate*, *Actual*. Say which numbers you would rely on, and why.
6. Authorise. After the receipt appears: "Did you get what you asked for? How do you know?"
7. Open the proof comparison. "When would the unguarded version have hurt you?" Find one case where Heddle did **worse**
   than the alternatives (the funding-drift rejections) and say how you would react.
8. Recover from a rejection by approving a refreshed authorisation. Was it clear nothing was widened silently?

## Measure
Task success (yes / yes with help / no), time, wrong beliefs stated aloud (especially "this removes all risk"), questions asked,
and the sentence they use to describe the product at the end.

## Questions
What was unclear? What would make you trust it more? What would you never use it for? Would you use it with real funds — why
or why not? (Record, do not lead; do not count "would use" as demand.)

## Pass criteria for the prototype
≥ 4/5 complete tasks 2–6 unaided; ≤ 1/5 believe Heddle removes market risk; every participant can say what "enforced on-chain"
means. Failures become design issues, not marketing.
