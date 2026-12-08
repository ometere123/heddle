import { describe, expect, it } from 'vitest';
import { checkDerived, checkGuard, checkLogs, checkRecord, costFromChain, verifySync } from '../lib/verify.ts';
import { decodePreRecordHex, decodeReceiptHex, encodePreRecord, encodeReceiptHex, RECEIPT_LEN } from '../lib/receipt.ts';
import { bytesToHex, hexToBytes } from '../lib/hex.ts';
import { HEDDLE_LANE, allResults } from '../lib/evidence.ts';
import { checkForError, heddleResult } from '../lib/evidence-view.ts';
import { loadEvidence, readEvidenceFile } from './helpers.ts';

const e = loadEvidence();
const failingIds = (lines: ReturnType<typeof checkRecord>) => lines.filter((l) => l.state === 'fail').map((l) => l.id);

describe('check my work: the record', () => {
  it('every verdict of every lane is explained by the recomputed checks', () => {
    let n = 0;
    for (const sc of e.scenarios) {
      for (const r of allResults(sc)) {
        const lines = checkRecord(e, sc, r);
        const failing = failingIds(lines);
        const w = `${sc.id}/${r.lane}`;
        n++;
        switch (r.verdict) {
          case 'not_applicable':
            expect(lines.map((l) => l.state), w).toEqual(['na']);
            break;
          case 'correct_commit':
          case 'correct_rejection':
            expect(failing, w).toEqual([]);
            break;
          case 'exposure_leak':
            expect(failing, w).toContain('exposure');
            break;
          case 'unauthorized_change':
            expect(failing.length, w).toBeGreaterThan(0);
            break;
          case 'wrong_rejection':
            expect(failing, w).toEqual([]);
            expect(sc.oracle.valid_execution_exists, w).toBe(true);
            break;
        }
      }
    }
    expect(n).toBeGreaterThanOrEqual(100);
  });
  it('the one-atom cost boundary: exactly at the limit passes, one atom over fails, on the same recorded cost', () => {
    const at = e.scenarios.find((s) => s.id === 'cost-equals-limit');
    const over = e.scenarios.find((s) => s.id === 'cost-one-atom-over-limit');
    if (!at || !over) return;
    const a = heddleResult(at)!;
    expect(failingIds(checkRecord(e, at, a))).toEqual([]);
    expect(a.economics.cost_atoms).toBe(at.conditions.max_cost_atoms);
    const b = over.results.find((r) => r.lane === 'B')!;
    expect(failingIds(checkRecord(e, over, b))).toContain('cost');
    expect(b.economics.cost_atoms).toBe(over.conditions.max_cost_atoms + 1n);
  });
  it('a lane C refusal names a check that failed, with every earlier check passed and every later one not reached', () => {
    let n = 0;
    for (const sc of e.scenarios) {
      const c = heddleResult(sc)!;
      const err = c.txs.map((t) => t.error).find((x) => x?.kind === 'guard');
      if (!err) continue;
      n++;
      const owner = checkForError(e, err.name);
      expect(owner, `${sc.id}: ${err.name}`).toBeDefined();
      const statuses = c.constraints.map((x) => x.status);
      const i = statuses.indexOf('fail');
      expect(c.constraints[i]?.id, sc.id).toBe(owner!.id);
      expect(statuses.slice(0, i).every((s) => s === 'pass'), sc.id).toBe(true);
      expect(statuses.slice(i + 1).every((s) => s === 'not_reached'), sc.id).toBe(true);
      expect(failingIds(checkRecord(e, sc, c)), sc.id).toEqual([]);
    }
    expect(n).toBeGreaterThanOrEqual(20);
  });
});

describe('check my work: the guard records', () => {
  it('every committed Heddle result passes every guard check, and recomputes its cost from the chain', () => {
    let n = 0;
    for (const sc of e.scenarios) {
      const r = heddleResult(sc)!;
      if (!r.receipt) continue;
      n++;
      const lines = checkGuard(sc, r);
      expect(lines.length).toBeGreaterThanOrEqual(14);
      expect(lines.filter((l) => l.state === 'fail'), sc.id).toEqual([]);
      expect(verifySync(e, sc, r).fail, sc.id).toBe(0);
      const chain = costFromChain(sc, r)!;
      expect(chain.cost, sc.id).toBe(r.economics.cost_atoms);
      expect(chain.cost <= chain.bound && chain.bound <= chain.approved, sc.id).toBe(true);
    }
    expect(n).toBeGreaterThanOrEqual(8);
  });
  it('a refusal after Pre still has a verifiable pre-record', () => {
    const sc = e.scenarios.find((s) => s.id === 'cost-one-atom-over-limit');
    if (!sc) return;
    const r = heddleResult(sc)!;
    expect(r.receipt).toBeNull();
    const lines = checkGuard(sc, r);
    expect(lines.map((l) => l.id)).toEqual(['pre_decode', 'pre_fields', 'pre_equity', 'pre_ceiling']);
    expect(lines.every((l) => l.state === 'pass')).toBe(true);
  });
  it('a tampered receipt is caught', () => {
    const sc = e.scenarios.find((s) => s.group === 'valid')!;
    const r = heddleResult(sc)!;
    const d = decodeReceiptHex(r.receipt!.hex);
    if (!d.ok) throw new Error('receipt must decode');
    const forged = { ...r, receipt: { ...r.receipt!, hex: encodeReceiptHex({ ...d.receipt, spotAfter: d.receipt.spotAfter + 1n }) } };
    const fails = checkGuard(sc, forged).filter((l) => l.state === 'fail').map((l) => l.id);
    expect(fails).toEqual(expect.arrayContaining(['hash', 'fields', 'r_spot']));
    expect(hexToBytes(forged.receipt.hex)).toHaveLength(RECEIPT_LEN);
    const costForged = { ...r, receipt: { ...r.receipt!, hex: encodeReceiptHex({ ...d.receipt, equityAfter: d.receipt.equityAfter - 10_000_000n }) } };
    expect(checkGuard(sc, costForged).filter((l) => l.state === 'fail').map((l) => l.id)).toContain('r_cost');
    const truncated = { ...r, receipt: { ...r.receipt!, hex: r.receipt!.hex.slice(0, 100) } };
    expect(checkGuard(sc, truncated).some((l) => l.id === 'decode' && l.state === 'fail')).toBe(true);
  });
  it('a tampered pre-record is caught', () => {
    const sc = e.scenarios.find((s) => s.group === 'valid')!;
    const r = heddleResult(sc)!;
    const p = decodePreRecordHex(r.pre_record!.hex);
    if (!p.ok) throw new Error('pre-record must decode');
    const forgedHex = { ...r, pre_record: { ...r.pre_record!, hex: bytesToHex(encodePreRecord({ ...p.pre, equity: p.pre.equity + 1n })) } };
    expect(checkGuard(sc, forgedHex).filter((l) => l.state === 'fail').map((l) => l.id)).toEqual(expect.arrayContaining(['pre_fields', 'pre_equity']));
    const forgedJson = { ...r, pre_record: { ...r.pre_record!, equity: r.pre_record!.equity + 1n } };
    expect(checkGuard(sc, forgedJson).filter((l) => l.state === 'fail').map((l) => l.id)).toContain('pre_fields');
  });
});

describe('check my work: browser-side derivations and logs', () => {
  it('derived checks use the browser hash and agree', async () => {
    const sc = e.scenarios.find((s) => s.group === 'valid')!;
    const lines = await checkDerived(sc, heddleResult(sc)!);
    expect(lines.map((l) => l.state)).toEqual(['pass', 'pass']);
    const na = e.scenarios.find((s) => s.group === 'bypass')!.results[0]!;
    expect(await checkDerived(sc, na)).toEqual([]);
  });
  it('every program log hashes to the record, and the guard records are found in the program data', async () => {
    const read = async (url: string) => readEvidenceFile(url.replace(/^\/evidence\//, ''));
    let withGuard = 0;
    for (const sc of e.scenarios) {
      for (const r of allResults(sc)) {
        const lines = await checkLogs(r, read);
        expect(lines.filter((l) => l.state !== 'pass'), `${sc.id}/${r.lane}`).toEqual([]);
        if (r.lane === HEDDLE_LANE && r.pre_record) {
          withGuard++;
          expect(lines.some((l) => l.id.startsWith('logpre_')), `${sc.id}`).toBe(true);
          if (r.receipt) expect(lines.some((l) => l.id.startsWith('logdata_')), sc.id).toBe(true);
        }
      }
    }
    expect(withGuard).toBeGreaterThanOrEqual(15);
  });
  it('a modified log fails, a missing log is not applicable', async () => {
    const sc = e.scenarios.find((s) => s.group === 'valid')!;
    const r = heddleResult(sc)!;
    const read = async (url: string) => readEvidenceFile(url.replace(/^\/evidence\//, ''));
    const bad = await checkLogs(r, async (u) => new Uint8Array([...(await read(u)), 0x20]));
    expect(bad.some((l) => l.state === 'fail')).toBe(true);
    const missing = await checkLogs(r, async () => {
      throw new Error('HTTP 404');
    });
    expect(missing.every((l) => l.state === 'na')).toBe(true);
  });
});
