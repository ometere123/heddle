/**
 * "Check my work": recompute, in the browser and with no server call, everything a result claims.
 *  - record checks (every lane): the before/after states obey the approved conditions (fee-excluded deltas);
 *  - guard checks (Heddle lane): the Pre record and the 192-byte receipt decode, hash, agree with each other and with
 *    the conditions, and the combined cost is recomputed from the chain's own records (pre.equity - receipt.equity_after);
 *  - derived + log checks (async): the swatch is re-derived with the browser's own SHA-256; the program logs are hashed
 *    and the guard's records are looked up among their `Program data:` lines.
 */
import { HEDDLE_LANE, logsUrl, type Evidence, type LaneResult, type Scenario } from './evidence.ts';
import { checkForError } from './evidence-view.ts';
import { fmtLots, fmtSol, fmtUsdc } from './format.ts';
import { bytesToHex, hexToBytes } from './hex.ts';
import { decodePreRecordHex, decodeReceiptHex, diffDecoded, diffPre, RECEIPT_LEN, PRE_RECORD_LEN } from './receipt.ts';
import { sha256Hex } from './sha.ts';
import { generateSwatch, swatchMaterial, swatchSeed } from './swatch.ts';

export type CheckState = 'pass' | 'fail' | 'na';
export interface CheckLine {
  id: string;
  group: 'record' | 'guard' | 'derived' | 'logs';
  label: string;
  state: CheckState;
  detail: string;
}
export interface VerifyReport {
  lines: CheckLine[];
  pass: number;
  fail: number;
  na: number;
}

const line = (id: string, group: CheckLine['group'], label: string, state: CheckState, detail: string): CheckLine => ({ id, group, label, state, detail });
const eq = (ok: boolean): CheckState => (ok ? 'pass' : 'fail');

export function summarise(lines: CheckLine[]): VerifyReport {
  return { lines, pass: lines.filter((l) => l.state === 'pass').length, fail: lines.filter((l) => l.state === 'fail').length, na: lines.filter((l) => l.state === 'na').length };
}

/** Checks that need only the before/after states and the economics of the record (all lanes). */
export function checkRecord(e: Evidence, sc: Scenario, r: LaneResult): CheckLine[] {
  if (r.outcome === 'not_applicable') return [line('na', 'record', 'This lane has nothing to do in this scenario', 'na', r.headline)];
  const c = sc.conditions;
  const k = e.setup.atoms_per_lot;
  const b = r.before;
  const a = r.after;
  const out: CheckLine[] = [];
  const sold = -r.delta.spot_atoms;
  const lotsMoved = r.delta.perp_atoms / k;
  const wantLots = b.perp_lots < 0n ? c.reduce_lots : -c.reduce_lots;
  const other = a.other_perp_lots - b.other_perp_lots;
  const got = r.economics.usdc_received_atoms;
  if (r.outcome === 'reverted') {
    const still = r.delta.spot_atoms === 0n && r.delta.perp_atoms === 0n && r.delta.exposure_atoms === 0n && other === 0n && got === 0n;
    out.push(line('unmoved', 'record', 'Reverted: nothing moved', eq(still), still ? `Spot ${fmtSol(b.spot_atoms)} and perp ${fmtLots(b.perp_lots)} lots, before and after (the network fee aside).` : 'A reverted transaction left a changed position.'));
  } else {
    out.push(line('spot', 'record', 'Spot changed by exactly the approved amount', eq(sold === c.sell_atoms), `Approved ${fmtSol(c.sell_atoms)} SOL; spot moved ${fmtSol(sold)} SOL (the network fee is paid in SOL and excluded).`));
    out.push(line('perp', 'record', 'Perp changed by exactly the approved lots, toward zero', eq(lotsMoved === wantLots), `Approved ${fmtLots(wantLots, { sign: true })} lots; perp moved ${fmtLots(lotsMoved, { sign: true })} (${fmtLots(b.perp_lots)} → ${fmtLots(a.perp_lots)}).`));
    out.push(line('exposure', 'record', 'Net exposure unchanged (E after = E before)', eq(r.delta.exposure_atoms === 0n), `Net exposure moved by ${fmtSol(r.delta.exposure_atoms, { sign: true })} SOL.`));
  }
  out.push(line('others', 'record', 'No position opened in any other market', eq(other === 0n), other === 0n ? 'Other markets unchanged.' : `Other markets changed by ${fmtLots(other, { sign: true })} lots.`));
  if (r.outcome !== 'reverted') {
    out.push(line('proceeds', 'record', 'USDC received at least the approved minimum', eq(got >= c.min_usdc_atoms), `Minimum ${fmtUsdc(c.min_usdc_atoms)}; received ${fmtUsdc(got)} USDC in the wallet.`));
    const cost = r.economics.cost_atoms;
    out.push(
      cost === null
        ? line('cost', 'record', 'Combined cost within the approved maximum', 'na', 'No cost of the approved operation exists: the legs did not both execute exactly as approved.')
        : line('cost', 'record', 'Combined cost within the approved maximum', eq(cost <= c.max_cost_atoms), `Cost ${fmtUsdc(cost)} USDC (equity before minus after); maximum ${fmtUsdc(c.max_cost_atoms)}.`),
    );
  }
  if (r.outcome === 'reverted') {
    if (!sc.oracle.state_matches_review) out.push(line('state', 'record', 'The state changed after you reviewed', 'na', 'This lane refused, so nothing ran on the changed state.'));
  } else {
    out.push(
      line(
        'state',
        'record',
        'It ran on the state you reviewed',
        eq(sc.oracle.state_matches_review),
        sc.oracle.state_matches_review ? 'The position, balances and accounting at landing equal the reviewed ones.' : 'The state at landing differs from the state you reviewed.',
      ),
    );
  }
  if (r.lane === HEDDLE_LANE && r.outcome === 'reverted') {
    const failed = r.constraints.filter((x) => x.status === 'fail');
    const err = r.txs.map((t) => t.error).find((x) => x?.kind === 'guard') ?? null;
    if (err) {
      const owner = checkForError(e, err.name);
      out.push(
        line('refusal', 'record', 'The refusal came from the check the guard names', eq(owner !== undefined && failed.length === 1 && failed[0]?.id === owner.id), `Error ${err.name} belongs to check “${owner?.id ?? 'unknown'}”; the record marks “${failed.map((x) => x.id).join(', ') || 'none'}” as failed.`),
      );
    }
  }
  return out;
}

/** The combined cost recomputed from the guard's own records: pre.equity - receipt.equity_after. */
export interface ChainCost {
  cost: bigint;
  /** What the guard enforced: equity_before_max - equity_after_min. */
  bound: bigint;
  approved: bigint;
}
export function costFromChain(sc: Scenario, r: LaneResult): ChainCost | null {
  if (!r.receipt || !r.pre_record) return null;
  // from the record BYTES, never from their JSON mirror
  const rc = decodeReceiptHex(r.receipt.hex);
  const p = decodePreRecordHex(r.pre_record.hex);
  if (!rc.ok || !p.ok) return null;
  return { cost: p.pre.equity - rc.receipt.equityAfter, bound: rc.receipt.equityBeforeMax - rc.receipt.equityAfterMin, approved: sc.conditions.max_cost_atoms };
}

/** Checks on the guard's own records (Heddle lane): the Pre record and, when committed, the receipt. */
export function checkGuard(sc: Scenario, r: LaneResult): CheckLine[] {
  const out: CheckLine[] = [];
  const c = sc.conditions;
  const pre = r.pre_record ? decodePreRecordHex(r.pre_record.hex) : null;
  if (r.pre_record && pre) {
    if (!pre.ok) {
      out.push(line('pre_decode', 'guard', 'The Pre record decodes', 'fail', pre.reason));
    } else {
      const p = pre.pre;
      out.push(line('pre_decode', 'guard', 'The Pre record decodes', 'pass', `${PRE_RECORD_LEN} bytes, magic HDDLPRE1, version ${p.version}.`));
      const dif = diffPre(p, r.pre_record);
      out.push(line('pre_fields', 'guard', 'Pre record fields equal the bytes', eq(dif.length === 0), dif.length === 0 ? 'Every field re-read from the bytes equals the recorded value.' : `Differs in: ${dif.join(', ')}`));
      out.push(line('pre_equity', 'guard', 'Equity A = wallet USDC + venue collateral + quote basis + funding', eq(p.equity === p.walletQuote + p.collateral + p.quoteBasis + p.funding), `${fmtUsdc(p.walletQuote)} + ${fmtUsdc(p.collateral)} + ${fmtUsdc(p.quoteBasis)} + ${fmtUsdc(p.funding)} = ${fmtUsdc(p.equity)} USDC.`));
      out.push(line('pre_ceiling', 'guard', 'Equity at Pre is not above the approved ceiling', eq(p.equity <= p.equityBeforeMax), `${fmtUsdc(p.equity)} ≤ ${fmtUsdc(p.equityBeforeMax)} USDC.`));
    }
  }
  if (!r.receipt) return out;
  const d = decodeReceiptHex(r.receipt.hex);
  if (!d.ok) return [...out, line('decode', 'guard', 'The receipt bytes decode', 'fail', d.reason)];
  const rc = d.receipt;
  out.push(line('decode', 'guard', 'The receipt bytes decode', 'pass', `${RECEIPT_LEN} bytes, magic HDDLRCPT, version ${rc.version}.`));
  const h = sha256Hex(hexToBytes(r.receipt.hex));
  out.push(line('hash', 'guard', 'SHA-256 of the receipt matches the record', eq(h === r.receipt.sha256), `sha256 = ${h}`));
  const dif = diffDecoded(rc, r.receipt.decoded);
  out.push(line('fields', 'guard', 'Decoded fields equal the bytes', eq(dif.length === 0), dif.length === 0 ? 'Every field re-read from the bytes equals the recorded value.' : `Differs in: ${dif.join(', ')}`));
  const k = rc.atomsPerLot;
  const q = rc.spotSoldAtoms;
  out.push(line('r_spot', 'guard', 'S after = S before − q', eq(rc.spotAfter === rc.spotBefore - q), `${fmtSol(rc.spotBefore)} − ${fmtSol(q)} = ${fmtSol(rc.spotBefore - q)}; receipt says ${fmtSol(rc.spotAfter)}.`));
  const shortBefore = rc.perpBeforeLots < 0n;
  const wantAfter = rc.perpBeforeLots + (shortBefore ? rc.perpReducedLots : -rc.perpReducedLots);
  const crossed = (rc.perpBeforeLots < 0n && rc.perpAfterLots > 0n) || (rc.perpBeforeLots > 0n && rc.perpAfterLots < 0n);
  out.push(line('r_perp', 'guard', 'P after = P before + q·k, toward zero and never through it', eq(rc.perpAfterLots === wantAfter && !crossed), `${fmtLots(rc.perpBeforeLots)} lots ${shortBefore ? '+' : '−'} ${fmtLots(rc.perpReducedLots)} = ${fmtLots(wantAfter)}; receipt says ${fmtLots(rc.perpAfterLots)}.`));
  const eBefore = rc.spotBefore + rc.perpBeforeLots * k;
  const eAfter = rc.spotAfter + rc.perpAfterLots * k;
  out.push(line('r_exposure', 'guard', 'E after = E before, recomputed from the positions', eq(eBefore === eAfter && eBefore === rc.exposureBefore && eAfter === rc.exposureAfter), `S + P·k: ${fmtSol(eBefore, { sign: true })} → ${fmtSol(eAfter, { sign: true })} SOL.`));
  out.push(line('r_q', 'guard', 'The amounts equal what you approved', eq(q === c.sell_atoms && rc.perpReducedLots === c.reduce_lots), `Approved ${fmtSol(c.sell_atoms)} SOL and ${fmtLots(c.reduce_lots)} lots; receipt has ${fmtSol(q)} SOL and ${fmtLots(rc.perpReducedLots)} lots.`));
  const got = rc.quoteAfter - rc.quoteBefore;
  out.push(line('r_proceeds', 'guard', 'USDC received ≥ the minimum the receipt echoes', eq(got >= rc.quoteMinOut && rc.quoteMinOut === c.min_usdc_atoms), `${fmtUsdc(got)} received; guard enforced a minimum of ${fmtUsdc(rc.quoteMinOut)} (approved ${fmtUsdc(c.min_usdc_atoms)}).`));
  out.push(
    line(
      'r_equity',
      'guard',
      'Equity after = wallet USDC + venue collateral + quote basis + funding',
      eq(rc.equityAfter === rc.quoteAfter + rc.collateralAfter + rc.quoteBasisAfter + rc.fundingAfter),
      `${fmtUsdc(rc.quoteAfter)} + ${fmtUsdc(rc.collateralAfter)} + ${fmtUsdc(rc.quoteBasisAfter)} + ${fmtUsdc(rc.fundingAfter)} = ${fmtUsdc(rc.equityAfter)} USDC.`,
    ),
  );
  const chain = costFromChain(sc, r);
  if (chain) {
    out.push(
      line(
        'r_cost',
        'guard',
        'Combined cost, recomputed from the chain, is within the bound the guard enforced',
        eq(chain.cost <= chain.bound && chain.bound <= chain.approved),
        `cost = pre equity − receipt equity = ${fmtUsdc(chain.cost, { dp: 6 })} USDC; enforced bound ${fmtUsdc(chain.bound, { dp: 6 })}; approved maximum ${fmtUsdc(chain.approved, { dp: 6 })}.`,
      ),
    );
    const rec = r.economics.cost_atoms;
    if (rec !== null) out.push(line('r_cost_match', 'guard', 'That cost equals the cost in the execution record', eq(rec === chain.cost), `${fmtUsdc(chain.cost, { dp: 6 })} from the chain records, ${fmtUsdc(rec, { dp: 6 })} in the record.`));
    if (pre?.ok) {
      const p = pre.pre;
      out.push(line('r_pre_post', 'guard', 'Pre and Post describe the same transaction', eq(p.nonce === rc.nonce && p.spot === rc.spotBefore && p.perpLots === rc.perpBeforeLots && p.walletQuote === rc.quoteBefore && p.equityBeforeMax === rc.equityBeforeMax), `Same nonce (${rc.nonce}), and the receipt's “before” equals what Pre measured.`));
    }
  } else {
    out.push(line('r_cost', 'guard', 'Combined cost, recomputed from the chain', 'na', 'This record has no Pre record, so the cost cannot be recomputed from chain evidence alone.'));
  }
  return out;
}

export function verifySync(e: Evidence, sc: Scenario, r: LaneResult): VerifyReport {
  return summarise([...checkRecord(e, sc, r), ...checkGuard(sc, r)]);
}

export function swatchInputFor(sc: Scenario, r: LaneResult, scaleAtoms: bigint) {
  return {
    material: swatchMaterial(r.receipt?.hex ?? null, r.txs.map((t) => t.logs_sha256)),
    scenarioId: sc.id,
    lane: r.lane,
    verdict: r.verdict,
    outcome: r.outcome,
    leakAtoms: r.delta.exposure_atoms,
    scaleAtoms,
    strayLots: r.after.other_perp_lots - r.before.other_perp_lots,
  };
}

async function webCryptoSha256(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const copy = new Uint8Array(bytes);
  return bytesToHex(new Uint8Array(await subtle.digest('SHA-256', copy)));
}

export type FetchBytes = (url: string) => Promise<Uint8Array>;
export const defaultFetchBytes: FetchBytes = async (url) => {
  const res = await fetch(url, { cache: 'force-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
};

/** Independent re-derivations using the browser's own SHA-256 (not the library used to render the page). */
export async function checkDerived(sc: Scenario, r: LaneResult): Promise<CheckLine[]> {
  const out: CheckLine[] = [];
  if (r.outcome === 'not_applicable') return out;
  if (r.receipt) {
    const wc = await webCryptoSha256(hexToBytes(r.receipt.hex));
    out.push(
      wc === null
        ? line('wc_receipt', 'derived', 'Receipt hash with the browser’s SHA-256', 'na', 'WebCrypto is unavailable in this context (it needs HTTPS or localhost).')
        : line('wc_receipt', 'derived', 'Receipt hash with the browser’s SHA-256', eq(wc === r.receipt.sha256), `sha256 = ${wc}`),
    );
  }
  const input = swatchInputFor(sc, r, sc.conditions.sell_atoms);
  const seed = swatchSeed(input);
  const sw = generateSwatch(input);
  const wc = await webCryptoSha256(new TextEncoder().encode(seed));
  out.push(
    wc === null
      ? line('swatch', 'derived', 'Swatch re-derived from its seed', 'na', `Seed: ${seed}`)
      : line('swatch', 'derived', 'Swatch re-derived from its seed', eq(wc === sw.digest), `SHA-256(seed) = ${wc.slice(0, 16)}…  seed = ${seed.length > 120 ? `${seed.slice(0, 117)}…` : seed}`),
  );
  return out;
}

function programDataHex(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/Program data:\s*([A-Za-z0-9+/=]+)/g)) {
    try {
      const bin = atob(m[1] ?? '');
      const u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      out.push(bytesToHex(u));
    } catch {
      /* not base64: ignore the line */
    }
  }
  return out;
}

/** Hash every program log of the result and compare with the record; find the guard's records among `Program data:` lines. */
export async function checkLogs(r: LaneResult, fetchBytes: FetchBytes = defaultFetchBytes): Promise<CheckLine[]> {
  const out: CheckLine[] = [];
  for (const tx of r.txs) {
    try {
      const bytes = await fetchBytes(logsUrl(tx.logs_file));
      const h = (await webCryptoSha256(bytes)) ?? sha256Hex(bytes);
      out.push(line(`log_${tx.logs_file}`, 'logs', `Program log “${tx.label}” matches its recorded hash`, eq(h === tx.logs_sha256), `${bytes.length.toLocaleString('en-US')} bytes · sha256 ${h.slice(0, 16)}…`));
      if (r.receipt || r.pre_record) {
        const datas = programDataHex(new TextDecoder().decode(bytes));
        if (r.pre_record) {
          const found = datas.includes(r.pre_record.hex);
          out.push(line(`logpre_${tx.logs_file}`, 'logs', 'The Pre record appears in the transaction’s program data', eq(found), found ? 'A “Program data:” line equals the Pre record bytes.' : 'No “Program data:” line equals the Pre record bytes.'));
        }
        if (r.receipt) {
          const found = datas.includes(r.receipt.hex);
          out.push(line(`logdata_${tx.logs_file}`, 'logs', 'The receipt appears in the transaction’s program data', eq(found), found ? 'A “Program data:” line equals the receipt bytes.' : 'No “Program data:” line equals the receipt bytes.'));
        }
      }
    } catch (err) {
      out.push(line(`log_${tx.logs_file}`, 'logs', `Program log “${tx.label}” matches its recorded hash`, 'na', `Could not load ${tx.logs_file}: ${err instanceof Error ? err.message : String(err)}`));
    }
  }
  return out;
}

export { HEDDLE_LANE };
