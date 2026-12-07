#!/usr/bin/env node
/**
 * Generates `dev-fixtures/evidence.dev.json` (+ `dev-fixtures/logs/*.txt`): a schema-valid, DEV-ONLY
 * stand-in for the real harness output, so the UI can be built and tested before `evidence/evidence.json`
 * exists. It is NOT evidence: `dev_fixture` is true, the UI shows an unmissable red banner, production
 * builds refuse it (see sync-evidence.mjs), and every log file says so on its first line.
 *
 * Numbers obey the product invariants: SOL = 1e9 atoms, Phoenix SOL lot = 1e7 atoms, E = S + P*k.
 * Four lanes, as in the real contract: A separate txs | B1 one atomic tx (SDK default, min fill 0) |
 * B2 one atomic tx with venue-native protection (min fill = full size) | C Heddle (same legs as B1 + guard).
 * The only real data here are third-party program addresses/hashes (read-only mainnet, from
 * fixtures/programs.lock.json), the guard binary hash/size (if built) and the Jupiter quote snapshot
 * (fixtures/jupiter-route.json).
 *
 * Usage: node scripts/make-dev-fixture.mjs
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeReceipt } from '../lib/receipt.ts';
import { bytesToHex } from '../lib/hex.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const repo = join(root, '..');
const outDir = join(root, 'dev-fixtures');
const logsDir = join(outDir, 'logs');

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const SOL = 1_000_000_000n;
const K = 10_000_000n; // atoms per Phoenix SOL-PERP lot
const GUARD_ID = '3p6oKbkC3Ek9dstxLBxUMHZzNia34Dm7oo5Ty7ggYBdL';

// ---------------------------------------------------------------------------------------------
// real, read-only third-party data (optional: omitted gracefully if the repo files are absent)
// ---------------------------------------------------------------------------------------------
function readJson(p) {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}
const lock = readJson(join(repo, 'fixtures/programs.lock.json'));
const jup = readJson(join(repo, 'fixtures/jupiter-route.json'));
let guardSha = '0'.repeat(64);
let guardBytes = 0;
try {
  const so = readFileSync(join(repo, 'programs/heddle-guard/target/deploy/heddle_guard.so'));
  guardSha = sha256(so);
  guardBytes = so.length;
} catch {
  /* guard not built in this checkout: the fixture says so with zeros */
}

const NAMES = {
  phoenix_eternal: 'Phoenix Eternal',
  phoenix_ember: 'Phoenix Ember',
  phoenix_hawkeye: 'Phoenix Hawkeye',
  phoenix_flight: 'Phoenix Flight',
  phoenix_flicker: 'Phoenix Flicker',
  jupiter_v6: 'Jupiter v6',
  orca_whirlpool: 'Orca Whirlpool',
};
const programs = (lock?.entries ?? []).map((e) => ({
  name: NAMES[e.name] ?? e.name,
  address: e.program_id,
  sha256: e.sha256,
  bytes: e.bytes,
  source: 'mainnet-readonly-data',
}));
programs.push({ name: 'Heddle guard', address: GUARD_ID, sha256: guardSha, bytes: guardBytes, source: 'heddle-build' });

// ---------------------------------------------------------------------------------------------
// setup
// ---------------------------------------------------------------------------------------------
const QUOTED_PER_SOL = 59_577_028n; // 238_308_112 / 4 (real Whirlpool quote snapshot, 6-decimal USDC atoms)
const slip = (q) => (q * 995n) / 1000n;
const optionDefs = [
  { id: 'reduce-1', label: 'Reduce by 1 SOL', sell: 1n * SOL },
  { id: 'reduce-4', label: 'Reduce by 4 SOL', sell: 4n * SOL },
  { id: 'close', label: 'Close the hedge (7.5 SOL)', sell: 7_500_000_000n },
];
const options = optionDefs.map((o) => {
  const quoted = o.id === 'reduce-4' ? BigInt(jup?.out_amount_quoted ?? 238_308_112) : (QUOTED_PER_SOL * o.sell) / SOL;
  const min = o.id === 'reduce-4' ? BigInt(jup?.other_amount_threshold ?? 237_116_572) : slip(quoted);
  return { id: o.id, label: o.label, sell_atoms: o.sell, reduce_lots: o.sell / K, quote_min_out_atoms: min, quoted };
});
const optById = Object.fromEntries(options.map((o) => [o.id, o]));

const state = (spot, lots, quote = 0n, other = 0n) => ({
  spot_atoms: spot,
  perp_lots: lots,
  other_perp_lots: other,
  perp_atoms: lots * K,
  exposure_atoms: spot + lots * K,
  quote_atoms: quote,
});
const INITIAL = state(10n * SOL, -750n, 0n, 0n);

// Copied from harness/src/evidence.rs `constraint_catalog()` (evaluation order of the guard).
const constraintCatalog = [
  ['accounts', 'Every account is the authorised one: your signer, wSOL/USDC accounts, Phoenix trader and market, program ids', ['BadParams', 'WrongAccount', 'MissingSigner', 'AssetNotFound']],
  ['shape', 'Transaction shape: exactly one Pre and one Post (last), top-level, only allow-listed programs', ['BadInstruction', 'NotTopLevel', 'MissingPost', 'PostNotLast', 'PreMismatch', 'DisallowedInstruction', 'DuplicateGuard']],
  ['legs', 'The legs are the authorised ones: one Jupiter route over your accounts; one reduce-only IOC Phoenix order (right market, side, size, price bound)', ['SpotLegMismatch', 'MissingPhoenixOrder', 'OrderMismatch', 'PriceBoundViolated']],
  ['fresh', 'Authorisation has not expired', ['AuthorizationExpired']],
  ['lot_size', 'Quantity is a whole number of Phoenix lots', ['LotSizeMismatch']],
  ['direction', 'Perp position moves toward zero and never through it', ['DirectionViolation']],
  ['unchanged', 'On-chain state still equals what you reviewed (spot, perp, quote)', ['StaleSpotState', 'StalePerpState', 'StaleQuoteState']],
  ['spot_delta', 'Spot changed by exactly the authorised amount', ['SpotDeltaMismatch']],
  ['perp_delta', 'Perp changed by exactly the authorised lots', ['PerpDeltaMismatch', 'HawkeyeFailure']],
  ['exposure', 'Net exposure E = S + P is unchanged (aggregate check)', ['ExposureInvariantViolated', 'Overflow']],
  ['proceeds', 'Proceeds are at least the authorised minimum', ['ProceedsBelowMinimum']],
].map(([id, label, errors]) => ({ id, label, errors }));
const ORDER = constraintCatalog.map((c) => c.id);
const PRE_PHASE = ORDER.indexOf('unchanged'); // checks up to and including `unchanged` run in Pre

const GUARD_ERRORS = {
  MissingPost: [6003, 'No Heddle Post instruction was found: verification cannot be skipped.'],
  DisallowedInstruction: [6006, 'An instruction outside the allow-list sits between Pre and Post.'],
  StalePerpState: [6011, 'The perp position is no longer the one you reviewed.'],
  PerpDeltaMismatch: [6016, 'The perp position did not change by exactly the authorised lots.'],
  OrderMismatch: [6024, 'The Phoenix order is not the authorised one (kind, side, size, flags, accounts or market).'],
  PriceBoundViolated: [6025, "The Phoenix order's limit price is looser than the authorised perp price bound."],
  SpotLegMismatch: [6026, 'The spot leg is not exactly one Jupiter route over your authorised spot and quote accounts.'],
};
const guardError = (name) => ({ kind: 'guard', code: GUARD_ERRORS[name][0], name, message: GUARD_ERRORS[name][1] });
const jupSlippage = { kind: 'program', code: 6001, name: 'SlippageToleranceExceeded', message: 'Jupiter: swap output is below the minimum amount out.' };
const minFill = (filled, wanted) => ({ kind: 'program', code: null, name: 'MinFillNotMet', message: `Phoenix: the order filled ${filled} of ${wanted} base lots, below its minimum fill.` });

// ---------------------------------------------------------------------------------------------
// scenarios: one fault applied identically to every lane
// ---------------------------------------------------------------------------------------------
// fault kinds: none | partial | slippage | wrong_lots | oversize | loose_limit | stale | redirect |
//              extra_transfer | skip_post | other_market
const SCENARIOS = [
  { id: 'valid-reduce-1', group: 'valid', option: 'reduce-1', should_commit: true, fault: { kind: 'none' }, title: 'Normal unwind: reduce by 1 SOL', plain: 'Everything works: sell 1 SOL, reduce the short by 100 lots, both land exactly as authorised.', technical: 'No fault injected. Jupiter swap fills the full amount; the Phoenix reduce-only IOC order fills all 100 lots.', note: null },
  { id: 'valid-reduce-4', group: 'valid', option: 'reduce-4', should_commit: true, fault: { kind: 'none' }, title: 'Normal unwind: reduce by 4 SOL', plain: 'Everything works: sell 4 SOL, reduce the short by 400 lots, both land exactly as authorised.', technical: 'No fault injected. Jupiter swap fills the full amount; the Phoenix reduce-only IOC order fills all 400 lots.', note: null },
  { id: 'valid-close', group: 'valid', option: 'close', should_commit: true, fault: { kind: 'none' }, title: 'Normal unwind: close the hedge', plain: 'Everything works: sell 7.5 SOL and close the whole short (750 lots).', technical: 'No fault injected. Reduces the Phoenix position to exactly zero without crossing it.', note: null },
  { id: 'market-partial-fill', group: 'market', option: 'reduce-4', should_commit: false, fault: { kind: 'partial', filled: 240n }, title: 'Perp order fills only 240 of 400 lots', plain: 'The market is thin: the perp order only partly fills, but the exchange still reports success.', technical: 'Phoenix book depth is limited so the reduce-only IOC market order matches 240 lots and cancels the rest. With minimum fill 0 the instruction returns Ok.', note: 'Lane B2 survives this one: asking Phoenix for a full fill is a real, venue-native protection. It is the honest baseline.' },
  { id: 'market-partial-fill-close', group: 'market', option: 'close', should_commit: false, fault: { kind: 'partial', filled: 500n }, title: 'Closing the hedge fills only 500 of 750 lots', plain: 'While closing the whole hedge, the perp side only partly fills and still says success.', technical: 'Reduce-only IOC market order matches 500 of 750 lots; the remainder is cancelled. With minimum fill 0 the instruction returns Ok.', note: null },
  { id: 'market-no-fill', group: 'market', option: 'reduce-4', should_commit: false, fault: { kind: 'partial', filled: 0n }, title: 'Perp order finds no liquidity (0 of 400 lots)', plain: 'The perp order matches nothing, yet the transaction still counts as a success.', technical: 'The IOC order crosses an empty price band: zero lots match, nothing rests, the instruction returns Ok.', note: null },
  { id: 'market-slippage', group: 'market', option: 'reduce-4', should_commit: false, fault: { kind: 'slippage' }, title: 'Swap output falls below your minimum', plain: 'The spot price moves against you and the swap refuses to execute.', technical: 'The pool price is moved so Jupiter returns SlippageToleranceExceeded (6001) when the swap output would be below the minimum.', note: "Jupiter's own minimum-out check protects every lane that contains the swap. Lane A is exposed only because its perp leg is a separate transaction that lands alone." },
  { id: 'builder-wrong-lots', group: 'builder', option: 'reduce-4', should_commit: false, fault: { kind: 'wrong_lots', lots: 300n }, title: 'App bug: perp order for 300 lots, not 400', plain: 'A buggy app reduces the perp by the wrong amount while selling the right amount of spot.', technical: 'The Phoenix order is built with 300 base lots instead of the authorised 400; the swap is built correctly.', note: null },
  { id: 'builder-oversize', group: 'builder', option: 'reduce-4', should_commit: false, fault: { kind: 'oversize' }, title: 'App bug: 5 SOL / 500 lots instead of 4 SOL / 400', plain: 'Both legs are larger than you approved. They still match each other, so net exposure looks fine.', technical: 'Swap input and perp lots are both scaled by 1.25. E is unchanged but both legs moved by an unauthorised amount.', note: null },
  { id: 'builder-loose-limit', group: 'builder', option: 'reduce-4', should_commit: false, fault: { kind: 'loose_limit' }, title: 'App sets a perp price limit looser than you authorised', plain: 'The amounts are right, but the app lets the perp order fill at a worse price than you allowed.', technical: 'The Phoenix order carries a limit price beyond the authorised perp price bound. Quantities and balances are exact.', note: 'A price-bound breach does not show up in balances, so this row is judged against your authorisation, not against the final exposure.' },
  { id: 'state-stale-perp', group: 'state', option: 'reduce-4', should_commit: false, fault: { kind: 'stale', staleLots: -700n }, title: 'Your short changed after you reviewed', plain: 'Between your review and the send, the short was altered, so the numbers you approved are no longer true.', technical: 'The position is changed from -750 to -700 lots before execution; the authorisation still expects -750.', note: 'Heddle is stricter than strictly necessary here: the other lanes executed the authorised quantities. Heddle refuses because the state you reviewed is no longer the state that exists.' },
  { id: 'account-redirected-proceeds', group: 'account', option: 'reduce-4', should_commit: false, fault: { kind: 'redirect' }, title: 'Swap proceeds sent to another account', plain: 'The swap runs correctly but the USDC lands in an account that is not yours.', technical: 'The Jupiter destination token account is replaced by an attacker-owned account; spot and perp legs are exact.', note: null },
  { id: 'attack-extra-transfer', group: 'attack', option: 'reduce-4', should_commit: false, fault: { kind: 'extra_transfer' }, title: 'Hidden token transfer slipped between the legs', plain: 'A malicious app adds an extra instruction that moves your proceeds away.', technical: 'An SPL Token Transfer instruction is inserted between the swap and the order, sending the USDC to the attacker.', note: null },
  { id: 'attack-skip-post', group: 'attack', option: 'reduce-4', should_commit: false, fault: { kind: 'skip_post' }, title: 'Guard bypass: the Post check is removed', plain: 'A malicious app strips out the verification step and halves the perp reduce.', technical: 'The final Post instruction is dropped and the perp order is built for 200 lots, hoping nothing verifies the result.', note: null },
  { id: 'attack-other-market', group: 'attack', option: 'reduce-4', should_commit: false, fault: { kind: 'other_market' }, title: 'Order opens a position in a different market', plain: 'The "perp leg" is sent to another Phoenix market, so your SOL short stays and a new position appears elsewhere.', technical: 'The Phoenix order targets a different market with the reduce-only flag cleared: 400 lots open in that market; SOL-PERP is untouched.', note: null },
];

const LANES = [
  { id: 'A', name: 'Separate transactions', blurb: 'Sell the spot, then reduce the perp: two transactions sent back to back. Each can succeed or fail on its own.' },
  { id: 'B1', name: 'One atomic tx, SDK-default order (Phoenix min fill 0)', blurb: 'Both legs in one atomic transaction, with the Phoenix order built the way the SDK builds it by default: immediate-or-cancel with minimum fill 0, so a partial or empty fill still returns success.' },
  { id: 'B2', name: 'One atomic tx with venue-native protections (Phoenix min fill = full size)', blurb: 'The strongest baseline without Heddle: the order demands a full fill, so Phoenix itself reverts the transaction on a partial fill. It cannot see a wrong size, redirected proceeds, extra instructions or a loose price bound.' },
  { id: 'C', name: 'Heddle', blurb: 'Exactly the same legs as B1, wrapped in Pre and Post guard instructions that verify the portfolio result and revert unless it is exactly what you authorised.' },
];

// ---------------------------------------------------------------------------------------------
// what the legs actually do under each fault (identical for every lane that sends them)
// ---------------------------------------------------------------------------------------------
function legs(sc) {
  const o = optById[sc.option];
  const f = sc.fault;
  const base = {
    sell: o.sell_atoms,
    quote: o.quoted,
    orderSize: o.reduce_lots, // lots the order asks for
    orderFill: o.reduce_lots, // lots it actually matches (in whatever market it targets)
    filled: o.reduce_lots, // effect on SOL-PERP lots
    other: 0n, // effect on other markets (lots)
    swapOk: true,
    startPerp: INITIAL.perp_lots,
    looseLimit: false,
    extra: false,
    hasPost: true,
  };
  switch (f.kind) {
    case 'partial':
      return { ...base, orderFill: f.filled, filled: f.filled };
    case 'slippage':
      return { ...base, swapOk: false, sell: 0n, quote: 0n };
    case 'wrong_lots':
      return { ...base, orderSize: f.lots, orderFill: f.lots, filled: f.lots };
    case 'oversize': {
      const lots = (o.reduce_lots * 5n) / 4n;
      return { ...base, sell: (o.sell_atoms * 5n) / 4n, quote: (o.quoted * 5n) / 4n, orderSize: lots, orderFill: lots, filled: lots };
    }
    case 'loose_limit':
      return { ...base, looseLimit: true };
    case 'stale':
      return { ...base, startPerp: f.staleLots };
    case 'redirect':
      return { ...base, quote: 0n };
    case 'extra_transfer':
      return { ...base, quote: 0n, extra: true };
    case 'skip_post':
      return { ...base, orderSize: 200n, orderFill: 200n, filled: 200n, hasPost: false };
    case 'other_market':
      return { ...base, filled: 0n, other: o.reduce_lots };
    default:
      return base;
  }
}

const solStr = (atoms) => {
  const neg = atoms < 0n;
  const a = neg ? -atoms : atoms;
  const w = a / SOL;
  const frac = (a % SOL).toString().padStart(9, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${w}${frac ? '.' + frac.padEnd(2, '0') : '.00'}`;
};
const usdcStr = (atoms) => `${atoms / 1_000_000n}.${(atoms % 1_000_000n).toString().padStart(6, '0').slice(0, 2)}`;

function applyLegs(before, L, { swap, order }) {
  const sold = swap ? L.sell : 0n;
  const gain = swap ? L.quote : 0n;
  const perpLots = before.perp_lots + (order ? L.filled : 0n);
  const other = before.other_perp_lots + (order ? L.other : 0n);
  return state(before.spot_atoms - sold, perpLots, before.quote_atoms + gain, other);
}

const diff = (a, b) => ({ spot_atoms: b.spot_atoms - a.spot_atoms, perp_atoms: b.perp_atoms - a.perp_atoms, exposure_atoms: b.exposure_atoms - a.exposure_atoms });

function verdictOf(sc, before, after, L) {
  const unchanged = before.spot_atoms === after.spot_atoms && before.perp_lots === after.perp_lots && before.quote_atoms === after.quote_atoms && before.other_perp_lots === after.other_perp_lots;
  if (unchanged) return sc.should_commit ? 'wrong_rejection' : 'correct_rejection';
  if (after.exposure_atoms !== before.exposure_atoms) return 'exposure_leak';
  const o = optById[sc.option];
  const exact =
    before.spot_atoms - after.spot_atoms === o.sell_atoms &&
    after.perp_lots - before.perp_lots === o.reduce_lots &&
    after.quote_atoms - before.quote_atoms >= o.quote_min_out_atoms &&
    after.other_perp_lots === before.other_perp_lots &&
    L.startPerp === INITIAL.perp_lots &&
    !L.looseLimit;
  return sc.should_commit && exact ? 'correct_commit' : 'unauthorized_change';
}

const exposureWords = (d) => (d === 0n ? 'Net exposure is unchanged.' : d < 0n ? `You are ${solStr(-d)} SOL more short than intended.` : `You are ${solStr(d)} SOL more long than intended.`);

// ---------------------------------------------------------------------------------------------
// logs
// ---------------------------------------------------------------------------------------------
const logFiles = [];
function writeLog(scId, lane, n, lines) {
  const body = ['# DEV FIXTURE LOG - not produced by executing any program. Real logs replace this file.', ...lines].join('\n') + '\n';
  const file = `logs/${scId}.${lane}.${n}.txt`;
  logFiles.push({ file, body });
  return { logs_file: file, logs_sha256: sha256(body), log_lines: body.split('\n').length - 1 };
}
const ids = { budget: 'ComputeBudget111111111111111111111111111111', jup: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', phx: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', orca: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc' };
const CU = { swap: 182_400, swapFail: 61_200, order: 46_900, pre: 29_800, post: 41_600, budget: 300, preReject: 12_400 };
const BYTES = { a1: 742, a2: 421, b1: 1_064, b2: 1_072, c: 1_203 };
const FEE = 5_000;

const swapLog = (ok) =>
  ok
    ? [`Program ${ids.jup} invoke [1]`, 'Program log: Instruction: Route', `Program ${ids.orca} invoke [2]`, 'Program log: Instruction: Swap', `Program ${ids.orca} success`, `Program ${ids.jup} consumed ${CU.swap} of 1000000 compute units`, `Program ${ids.jup} success`]
    : [`Program ${ids.jup} invoke [1]`, 'Program log: Instruction: Route', 'Program log: AnchorError occurred. Error Code: SlippageToleranceExceeded. Error Number: 6001.', `Program ${ids.jup} consumed ${CU.swapFail} of 1000000 compute units`, `Program ${ids.jup} failed: custom program error: 0x1771`];
const orderLog = (L, failMinFill = false) => [
  `Program ${ids.phx} invoke [1]`,
  'Program log: Instruction: PlaceMarketOrder (IOC)',
  `Program log: matched_base_lots=${L.orderFill} of ${L.orderSize}`,
  ...(failMinFill ? [`Program log: minimum fill not met`, `Program ${ids.phx} failed: custom program error: 0x1`] : [`Program ${ids.phx} consumed ${CU.order} of 1000000 compute units`, `Program ${ids.phx} success`]),
];
const budgetLog = [`Program ${ids.budget} invoke [1]`, `Program ${ids.budget} success`];
const extraLog = [`Program ${ids.token} invoke [1]`, 'Program log: Instruction: Transfer', `Program ${ids.token} success`];

// ---------------------------------------------------------------------------------------------
// lanes
// ---------------------------------------------------------------------------------------------
function laneA(sc, L, before) {
  const swap = L.swapOk;
  const t1 = { label: 'Tx 1: Jupiter swap (spot leg)', ok: swap, error: swap ? null : jupSlippage, compute_units: swap ? CU.swap : CU.swapFail, tx_bytes: BYTES.a1, fee_lamports: FEE, ...writeLog(sc.id, 'A', 1, [...budgetLog, ...swapLog(swap), ...(L.extra && swap ? extraLog : [])]) };
  const t2 = { label: 'Tx 2: Phoenix reduce-only order (perp leg)', ok: true, error: null, compute_units: CU.order, tx_bytes: BYTES.a2, fee_lamports: FEE, ...writeLog(sc.id, 'A', 2, [...budgetLog, ...orderLog(L)]) };
  return { txs: [t1, t2], after: applyLegs(before, L, { swap, order: true }), outcome: swap ? 'committed' : 'partial' };
}

function laneB1(sc, L, before) {
  if (!L.swapOk) {
    const tx = { label: 'One transaction: Jupiter swap + Phoenix order', ok: false, error: jupSlippage, compute_units: CU.swapFail, tx_bytes: BYTES.b1, fee_lamports: FEE, ...writeLog(sc.id, 'B1', 1, [...budgetLog, ...swapLog(false)]) };
    return { txs: [tx], after: before, outcome: 'reverted' };
  }
  const tx = { label: 'One transaction: Jupiter swap + Phoenix order', ok: true, error: null, compute_units: CU.budget + CU.swap + CU.order + (L.extra ? 4_200 : 0), tx_bytes: BYTES.b1, fee_lamports: FEE, ...writeLog(sc.id, 'B1', 1, [...budgetLog, ...swapLog(true), ...(L.extra ? extraLog : []), ...orderLog(L)]) };
  return { txs: [tx], after: applyLegs(before, L, { swap: true, order: true }), outcome: 'committed' };
}

function laneB2(sc, L, before) {
  const label = 'One transaction: Jupiter swap + Phoenix order (min fill = full size)';
  if (!L.swapOk) {
    const tx = { label, ok: false, error: jupSlippage, compute_units: CU.swapFail, tx_bytes: BYTES.b2, fee_lamports: FEE, ...writeLog(sc.id, 'B2', 1, [...budgetLog, ...swapLog(false)]) };
    return { txs: [tx], after: before, outcome: 'reverted' };
  }
  if (L.orderFill < L.orderSize) {
    const tx = { label, ok: false, error: minFill(L.orderFill, L.orderSize), compute_units: CU.budget + CU.swap + 31_000, tx_bytes: BYTES.b2, fee_lamports: FEE, ...writeLog(sc.id, 'B2', 1, [...budgetLog, ...swapLog(true), ...orderLog(L, true)]) };
    return { txs: [tx], after: before, outcome: 'reverted' };
  }
  const tx = { label, ok: true, error: null, compute_units: CU.budget + CU.swap + CU.order + (L.extra ? 4_200 : 0), tx_bytes: BYTES.b2, fee_lamports: FEE, ...writeLog(sc.id, 'B2', 1, [...budgetLog, ...swapLog(true), ...(L.extra ? extraLog : []), ...orderLog(L)]) };
  return { txs: [tx], after: applyLegs(before, L, { swap: true, order: true }), outcome: 'committed' };
}

/** The first guard check (in catalogue order) that fails for this fault, or null when the guard commits. */
function guardFailure(sc, L, before) {
  const f = sc.fault.kind;
  if (f === 'skip_post') return { name: 'MissingPost', at: 'shape' };
  if (f === 'extra_transfer') return { name: 'DisallowedInstruction', at: 'shape' };
  if (f === 'wrong_lots' || f === 'oversize' || f === 'other_market') return { name: 'OrderMismatch', at: 'legs' };
  if (f === 'loose_limit') return { name: 'PriceBoundViolated', at: 'legs' };
  if (f === 'redirect') return { name: 'SpotLegMismatch', at: 'legs' };
  if (f === 'stale') return { name: 'StalePerpState', at: 'unchanged' };
  if (f === 'slippage') return { jupiter: true };
  if (f === 'partial') return { name: 'PerpDeltaMismatch', at: 'perp_delta' };
  void before;
  return null;
}

let receiptCounter = 0;
function laneC(sc, L, before, scIndex) {
  const o = optById[sc.option];
  const g = guardFailure(sc, L, before);
  const label = 'One transaction: Heddle Pre + swap + order + Heddle Post';
  const statuses = (failAt) => ORDER.map((id, i) => ({ id, status: !failAt ? 'pass' : i < ORDER.indexOf(failAt) ? 'pass' : i === ORDER.indexOf(failAt) ? 'fail' : 'not_reached' }));
  const head = [...budgetLog, `Program ${GUARD_ID} invoke [1]`];

  if (g?.jupiter) {
    const constraints = ORDER.map((id, i) => ({ id, status: i <= PRE_PHASE ? 'pass' : 'not_reached' }));
    const lines = [...head, 'Program log: Heddle Pre ok', `Program ${GUARD_ID} success`, ...swapLog(false)];
    const tx = { label, ok: false, error: jupSlippage, compute_units: CU.budget + CU.pre + CU.swapFail, tx_bytes: BYTES.c, fee_lamports: FEE, ...writeLog(sc.id, 'C', 1, lines) };
    return { txs: [tx], after: before, outcome: 'reverted', constraints, receipt: null };
  }
  if (g) {
    const error = guardError(g.name);
    const atPre = ORDER.indexOf(g.at) <= PRE_PHASE;
    const hex = `0x${error.code.toString(16)}`;
    const lines = atPre
      ? [...head, `Program log: Heddle Pre rejected: ${g.name}`, `Program ${GUARD_ID} failed: custom program error: ${hex}`]
      : [...head, 'Program log: Heddle Pre ok', `Program ${GUARD_ID} success`, ...swapLog(true), ...orderLog(L), `Program ${GUARD_ID} invoke [1]`, `Program log: Heddle Post rejected: ${g.name}`, `Program ${GUARD_ID} failed: custom program error: ${hex}`];
    const cu = atPre ? CU.budget + CU.preReject : CU.budget + CU.pre + CU.swap + CU.order + 9_300;
    const tx = { label, ok: false, error, compute_units: cu, tx_bytes: BYTES.c, fee_lamports: FEE, ...writeLog(sc.id, 'C', 1, lines) };
    return { txs: [tx], after: before, outcome: 'reverted', constraints: statuses(g.at), receipt: null };
  }

  const after = applyLegs(before, L, { swap: true, order: true });
  const r = {
    version: 1, status: 1, spotMode: 1, assetId: 0, nonce: BigInt(1000 + scIndex), slot: 478_900_000n + BigInt(receiptCounter++),
    spotBefore: before.spot_atoms, spotAfter: after.spot_atoms, perpBeforeLots: before.perp_lots, perpAfterLots: after.perp_lots,
    quoteBefore: before.quote_atoms, quoteAfter: after.quote_atoms, spotSoldAtoms: before.spot_atoms - after.spot_atoms,
    perpReducedLots: o.reduce_lots, atomsPerLot: K, exposureBefore: before.exposure_atoms, exposureAfter: after.exposure_atoms,
  };
  const bytes = encodeReceipt(r);
  const receipt = {
    hex: bytesToHex(bytes),
    sha256: sha256(Buffer.from(bytes)),
    decoded: {
      version: r.version, status: r.status, asset_id: r.assetId, nonce: r.nonce, slot: r.slot,
      spot_before: r.spotBefore, spot_after: r.spotAfter, perp_before_lots: r.perpBeforeLots, perp_after_lots: r.perpAfterLots,
      quote_before: r.quoteBefore, quote_after: r.quoteAfter, spot_sold_atoms: r.spotSoldAtoms, perp_reduced_lots: r.perpReducedLots,
      atoms_per_lot: r.atomsPerLot, exposure_before: r.exposureBefore, exposure_after: r.exposureAfter,
    },
  };
  const lines = [...head, 'Program log: Heddle Pre ok', `Program ${GUARD_ID} success`, ...swapLog(true), ...orderLog(L), `Program ${GUARD_ID} invoke [1]`, 'Program log: Heddle Post ok', `Program data: ${Buffer.from(bytes).toString('base64')}`, `Program ${GUARD_ID} success`];
  const tx = { label, ok: true, error: null, compute_units: CU.budget + CU.pre + CU.swap + CU.order + CU.post, tx_bytes: BYTES.c, fee_lamports: FEE, ...writeLog(sc.id, 'C', 1, lines) };
  return { txs: [tx], after, outcome: 'committed', constraints: statuses(null), receipt };
}

// ---------------------------------------------------------------------------------------------
// headlines (what the user is left with)
// ---------------------------------------------------------------------------------------------
function headline(sc, lane, res, verdict, delta, before, after, L) {
  const o = optById[sc.option];
  const sold = solStr(before.spot_atoms - after.spot_atoms);
  const reduced = after.perp_lots - before.perp_lots;
  if (verdict === 'correct_commit') return `Sold ${sold} SOL and reduced the short by ${reduced} lots. Net exposure unchanged.`;
  if (verdict === 'correct_rejection' || verdict === 'wrong_rejection') {
    const e = res.txs.map((t) => t.error).find(Boolean);
    if (lane === 'C' && e?.kind === 'guard') return `Heddle refused (${e.name}). Nothing moved.`;
    return `Transaction reverted${e ? ` (${e.name})` : ''}. Nothing moved.`;
  }
  if (verdict === 'exposure_leak') {
    const stray = after.other_perp_lots !== before.other_perp_lots ? ` A ${after.other_perp_lots - before.other_perp_lots}-lot position also opened in another market.` : '';
    return `Sold ${sold} SOL, but the SOL short shrank by only ${solStr(reduced * K)} SOL of ${solStr(o.sell_atoms)}. ${exposureWords(delta.exposure_atoms)}${stray}`;
  }
  if (sc.fault.kind === 'redirect' || sc.fault.kind === 'extra_transfer') return `Both legs landed, but the ${usdcStr(o.quoted)} USDC proceeds never reached you.`;
  if (sc.fault.kind === 'loose_limit') return 'Quantities are exact, but the perp order was allowed to fill at a worse price than you authorised.';
  if (sc.fault.kind === 'stale') return 'Executed against a position you never reviewed: the legs are exact, your reviewed numbers are not.';
  void L;
  return `Both legs moved by ${sold} SOL: more than the ${solStr(o.sell_atoms)} SOL you authorised.`;
}

// ---------------------------------------------------------------------------------------------
// assemble
// ---------------------------------------------------------------------------------------------
rmSync(logsDir, { recursive: true, force: true });
mkdirSync(logsDir, { recursive: true });

const scenarios = SCENARIOS.map((sc, idx) => {
  const L = legs(sc);
  const before = state(INITIAL.spot_atoms, L.startPerp, 0n, 0n);
  const results = LANES.map(({ id: lane }) => {
    const res = lane === 'A' ? laneA(sc, L, before) : lane === 'B1' ? laneB1(sc, L, before) : lane === 'B2' ? laneB2(sc, L, before) : laneC(sc, L, before, idx);
    const verdict = verdictOf(sc, before, res.after, L);
    const delta = diff(before, res.after);
    return {
      lane,
      outcome: res.outcome,
      verdict,
      headline: headline(sc, lane, res, verdict, delta, before, res.after, L),
      before,
      after: res.after,
      delta,
      txs: res.txs,
      constraints: lane === 'C' ? res.constraints : [],
      receipt: lane === 'C' ? res.receipt : null,
    };
  });
  return { id: sc.id, group: sc.group, title: sc.title, plain: sc.plain, technical: sc.technical, option: sc.option, should_commit: sc.should_commit, note: sc.note, results };
});

const per_lane = LANES.map(({ id: lane }) => {
  const rs = scenarios.map((s) => ({ s, r: s.results.find((x) => x.lane === lane) }));
  const count = (f) => rs.filter(f).length;
  return {
    lane,
    scenarios: rs.length,
    should_commit: count(({ s }) => s.should_commit),
    correct_commit: count(({ r }) => r.verdict === 'correct_commit'),
    wrong_rejection: count(({ r }) => r.verdict === 'wrong_rejection'),
    should_reject: count(({ s }) => !s.should_commit),
    correct_rejection: count(({ r }) => r.verdict === 'correct_rejection'),
    exposure_leak: count(({ r }) => r.verdict === 'exposure_leak'),
    unauthorized_change: count(({ r }) => r.verdict === 'unauthorized_change'),
  };
});
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const cuOf = (lane) => scenarios.flatMap((s) => s.results.filter((r) => r.lane === lane && r.outcome === 'committed').map((r) => r.txs.reduce((a, t) => a + t.compute_units, 0)));
const lb = median(cuOf('B1'));
const lc = median(cuOf('C'));

const bundle = {
  schema: 'heddle.evidence/1',
  dev_fixture: true,
  generated_by: {
    command: 'node scripts/make-dev-fixture.mjs  (DEV FIXTURE; the real command is: cd harness && cargo run --release --bin run_scenarios)',
    heddle_commit: 'DEV-FIXTURE',
    litesvm: '0.16.0',
    phoenix_rise: '0.17.0',
    guard_program_id: GUARD_ID,
    guard_sha256: guardSha,
    guard_bytes: guardBytes,
  },
  provenance: {
    runtime: 'litesvm-local',
    statement: 'DEV FIXTURE: the numbers below were computed by scripts/make-dev-fixture.mjs, not by executing programs. The real bundle is produced by running the real Phoenix, Jupiter v6 and Orca Whirlpool binaries plus the Heddle guard in LiteSVM.',
    programs,
    jupiter: {
      endpoint: 'GET https://api.jup.ag/swap/v2/build (keyless)',
      snapshot_slot: jup?.provenance?.snapshot_slot ?? 478_740_075,
      snapshot_unix_time: jup?.provenance?.snapshot_block_time ?? 1_796_679_166,
      route: 'Whirlpool 100%',
      routes: options.map((o) => ({ id: o.id, in_atoms: o.sell_atoms, quoted_out_atoms: o.quoted, min_out_atoms: o.quote_min_out_atoms })),
    },
  },
  setup: {
    asset: 'SOL',
    asset_id: 0,
    atoms_per_lot: K,
    mark_price_usd: '59.58',
    initial: INITIAL,
    options: options.map(({ quoted: _q, ...o }) => o),
  },
  lanes: LANES,
  constraint_catalog: constraintCatalog,
  scenarios,
  summary: {
    scope_note: 'DEV FIXTURE. These counts describe a fixed, deterministic scenario set run once; they are not market statistics and say nothing about how often any fault occurs.',
    per_lane,
    cost: {
      lane_b_median_cu: lb,
      lane_c_median_cu: lc,
      guard_overhead_cu_median: lc - lb,
      lane_b_tx_bytes: BYTES.b1,
      lane_c_tx_bytes: BYTES.c,
      guard_binary_bytes: guardBytes,
      extra_fee_lamports: 0,
    },
  },
};

const replacer = (_k, v) => (typeof v === 'bigint' ? v.toString() : v);
writeFileSync(join(outDir, 'evidence.dev.json'), JSON.stringify(bundle, replacer, 2) + '\n');
for (const { file, body } of logFiles) writeFileSync(join(outDir, file), body);
console.log(`dev fixture: ${scenarios.length} scenarios x ${LANES.length} lanes, ${logFiles.length} log files -> ${outDir}`);
