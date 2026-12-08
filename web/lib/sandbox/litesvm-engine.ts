/**
 * LiteSVM engine: builds the recorded world (harness `export_sandbox`), applies a market condition, and executes the guarded unwind
 * transaction for real: the Heddle guard and the Jupiter v6 / Orca Whirlpool / Phoenix mainnet binaries run inside LiteSVM.
 * Immutable inputs (program bytes, decoded accounts, conditions) are cached across warm invocations; state never is:
 * each request builds a fresh LiteSVM and replays the session's ops.
 */
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { LiteSVM, Clock, Rent } from 'litesvm';
import type { Address, Lamports } from '@solana/kit';
import type { Balances, ConditionInfo, DecodedPre, DecodedReceipt, ExecuteSummary, StrategyInfo } from './contract.ts';
import type { Engine, EngineWorld, ExecOut, QuoteOut } from './engine-types.ts';
import { encodeParams, GUARD_ERRORS, IX_POST, IX_PRE, OP_UNWIND, PARAMS_VERSION, SPOT_NATIVE_SOL } from './params.ts';
import { compileV0, signerFromSeed, type AltTable, type Ix, type Signer } from './tx.ts';
import { SandboxError } from './service.ts';
import type { Adversarial, Op } from './session.ts';
import { decodePreRecord, decodeReceipt, type PreRecord, type Receipt } from '../receipt.ts';
import { base58Decode } from '../base58.ts';
import { b58encode } from './b58.ts';

interface JIx { programId: string; accounts?: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; dataBase64: string }
interface JAcc { address: string; dataBase64: string; executable: boolean; lamports: number | string; owner: string }
interface WorldJson {
  accounts: JAcc[];
  addresses: Record<string, string | string[]>;
  clock: { slot: number; unixTimestamp: number; epoch: number; epochStartTimestamp: number; leaderScheduleEpoch: number };
  guardAccountMetas: JIx['accounts'];
  heddleAlt: { key: string; addresses: string[]; lamports: string; owner: string };
  limitRules: { headroomAtoms: number; validForSlots: number };
  market: { assetId: number; atomsPerLot: number; tickAtomsPerLot: number };
  phoenixOrder: { patch: { lotsU64LE: [number, number]; priceTicksU64LE: [number, number] }; templates: Record<string, JIx> };
  programs: { name: string; programId: string; sha256: string }[];
  quotes: { lots: number; out0: number; cost0: number; lastTick: number; inAmountAtoms: number; generous: { capTicks: number; maxCost: number; minOut: number } }[];
  review: { assetId: number; atbCount: number; gtiCount: number; equity: number; perpLots: number; slot: number; feeLamportsOneSig: number };
  route: {
    alts: { key: string; addresses: string[] }[]; baseInAmountAtoms: string; cleanup: JIx; computeBudget: JIx[]; setup: JIx[]; swap: JIx;
    patch: { swapData: { inAmountU64LE: [number, number]; quotedOutU64LE: [number, number]; slippageBpsU16LE: [number, number] } };
  };
  signer: { address: string; secretKey64Base64: string };
}
interface ConditionJson { id: string; title: string; plain: string; accounts: JAcc[]; clock: WorldJson['clock'] | null; removed: string[] }
interface GoldenJson { cases: { id: string; preDataBase64?: string; outcome: { preRecord: { collateral: number; quoteBasis: number; funding: number } | null } }[] }

const FEE = 5_000n;
const ALT_PROGRAM = 'AddressLookupTab1e1111111111111111111111111';
const SYSTEM = '11111111111111111111111111111111';
const b64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));
const dec = (a: JAcc) => ({ lamports: BigInt(a.lamports), data: b64(a.dataBase64), owner: a.owner, executable: a.executable, address: a.address });
const j64 = (i: JIx): Ix => ({ programId: i.programId, accounts: (i.accounts ?? []).map((m) => ({ ...m })), data: b64(i.dataBase64) });

function setAcc(svm: LiteSVM, a: { address: string; lamports: bigint; data: Uint8Array; owner: string; executable: boolean }) {
  svm.setAccount({ address: a.address as Address, lamports: a.lamports as Lamports, data: a.data, programAddress: a.owner as Address, executable: a.executable, space: BigInt(a.data.length) });
}
const tokenAmount = (d: Uint8Array): bigint => (d.length >= 72 ? new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(64, true) : 0n);
const bigStr = (n: bigint | number): string => n.toString();

interface Venue { perpLots: bigint; collateral: bigint; basis: bigint; funding: bigint; equity: bigint }

export class Bundle {
  w: WorldJson;
  programs: { id: string; bytes: Uint8Array; name: string }[] = [];
  base: ReturnType<typeof dec>[];
  conditionsMeta: ConditionInfo[];
  conditionCache = new Map<string, { info: ConditionJson; accounts: ReturnType<typeof dec>[] }>();
  initialVenue: Venue;
  signer: Signer;
  dir: string;
  constructor(dir: string, programsDir: string, guardPath: string) {
    this.dir = dir;
    this.w = JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')) as WorldJson;
    for (const p of this.w.programs) {
      const path = p.name === 'heddle_guard' ? guardPath : join(programsDir, `${p.name}.so`);
      if (!existsSync(path)) throw new SandboxError('engine_unavailable', `Program binary missing: ${p.name}`, 503);
      const bytes = new Uint8Array(readFileSync(path));
      const sha = createHash('sha256').update(bytes).digest('hex');
      if (sha !== p.sha256) throw new SandboxError('engine_unavailable', `Program ${p.name} does not match the pinned sha256`, 503);
      this.programs.push({ id: p.programId, bytes, name: p.name });
    }
    this.base = this.w.accounts.map(dec);
    const cdir = join(dir, 'conditions');
    const ids = ['none', 'pool-shift-adverse', 'pool-shift-favourable', 'thin-book', 'no-perp-liquidity', 'funding-adverse', 'funding-favourable', 'extra-position'];
    this.conditionsMeta = ids.filter((id) => existsSync(join(cdir, `${id}.json`))).map((id) => {
      const raw = JSON.parse(readFileSync(join(cdir, `${id}.json`), 'utf8')) as ConditionJson;
      this.conditionCache.set(id, { info: raw, accounts: raw.accounts.map(dec) });
      return { id, label: raw.title, description: raw.plain, adverse: id !== 'none' && !id.endsWith('favourable') };
    });
    // Initial venue decomposition (collateral/basis/funding) from the recorded review measurement.
    const g = JSON.parse(readFileSync(join(dir, 'golden.json'), 'utf8')) as GoldenJson;
    const pre = g.cases.find((c) => c.outcome.preRecord)!.outcome.preRecord!;
    this.initialVenue = { perpLots: BigInt(this.w.review.perpLots), collateral: BigInt(pre.collateral), basis: BigInt(pre.quoteBasis), funding: BigInt(pre.funding), equity: BigInt(this.w.review.equity) };
    this.signer = signerFromSeed(new Uint8Array(Buffer.from(this.w.signer.secretKey64Base64, 'base64').subarray(0, 32)));
    if (this.signer.publicKey !== this.w.signer.address) throw new SandboxError('engine_unavailable', 'Sandbox signer mismatch', 503);
  }
}

export interface LimitInputs { lots: number; minOut: bigint; maxCost: bigint; capTicks?: number; adversarial?: Adversarial }

export class SandboxWorld implements EngineWorld {
  svm: LiteSVM;
  venue: Venue;
  committed = 0;
  private hist: ExecuteSummary[] = [];
  b: Bundle;
  constructor(b: Bundle) {
    this.b = b;
    const t = performance.now();
    this.svm = new LiteSVM();
    // Match the harness's rent schedule (6960 lamports/byte, threshold 1.0): the npm build defaults to the newer 5080.
    this.svm.setRent(new Rent(6960n, 1.0, 50));
    for (const p of b.programs) this.svm.addProgram(p.id as Address, p.bytes);
    for (const a of b.base) setAcc(this.svm, a);
    this.setClock(b.w.clock);
    this.venue = { ...b.initialVenue };
    this.buildMs = performance.now() - t;
  }
  buildMs: number;

  private setClock(c: WorldJson['clock']) {
    this.svm.setClock(new Clock(BigInt(c.slot), BigInt(c.epochStartTimestamp), BigInt(c.epoch), BigInt(c.leaderScheduleEpoch), BigInt(c.unixTimestamp)));
  }
  private lamports(a: string): bigint {
    return this.svm.getBalance(a as Address) ?? 0n;
  }
  private data(a: string): Uint8Array {
    const m = this.svm.getAccount(a as Address);
    return m.exists ? m.data : new Uint8Array(0);
  }
  private balancesFrom(get: (a: string) => { lamports: bigint; data: Uint8Array }, v: Venue): Balances {
    const A = this.b.w.addresses as Record<string, string>;
    const wallet = get(A.user!).lamports, wsol = get(A.wsolAta!).lamports, usdcAcc = get(A.usdcAta!);
    const usdc = tokenAmount(usdcAcc.data);
    const spot = wallet + wsol + usdcAcc.lamports;
    return {
      spotLamports: bigStr(spot), walletLamports: bigStr(wallet), wsolAtaLamports: bigStr(wsol), usdcAtoms: bigStr(usdc), perpLots: bigStr(v.perpLots),
      collateralAtoms: bigStr(v.collateral), quoteBasisAtoms: bigStr(v.basis), fundingAtoms: bigStr(v.funding),
      equityAtoms: bigStr(v.equity), exposureAtoms: bigStr(spot + v.perpLots * BigInt(this.b.w.market.atomsPerLot)),
    };
  }
  balances(): Balances {
    return this.balancesFrom((a) => ({ lamports: this.lamports(a), data: this.data(a) }), this.venue);
  }
  history(): ExecuteSummary[] {
    return this.hist;
  }

  private params(i: LimitInputs, capTicks: number) {
    const w = this.b.w;
    const A = w.addresses as Record<string, string>;
    const slot = this.svm.getClock().slot;
    const spotBefore = this.lamports(A.user!) + this.lamports(A.wsolAta!) + this.lamports(A.usdcAta!) - FEE;
    const quoteBefore = tokenAmount(this.data(A.usdcAta!));
    let validUntil = slot + BigInt(w.limitRules.validForSlots);
    let expectedSpot = spotBefore;
    if (i.adversarial === 'expired') validUntil = slot - 1n;
    if (i.adversarial === 'stale_spot') expectedSpot = spotBefore + 1_000_000n;
    const eq = this.venue.equity;
    return {
      version: PARAMS_VERSION, op: OP_UNWIND, spotMode: SPOT_NATIVE_SOL, spotDecimals: 9, assetId: w.market.assetId, gtiCount: w.review.gtiCount,
      atbCount: w.review.atbCount, maxBasisBps: 0, nonce: 1n, validUntilSlot: validUntil, expectedSpotBefore: expectedSpot,
      expectedPerpBefore: this.venue.perpLots, expectedQuoteBefore: quoteBefore, spotSellAtoms: BigInt(i.lots) * BigInt(w.market.atomsPerLot),
      perpReduceLots: BigInt(i.lots), quoteMinOutAtoms: i.minOut, perpPriceLimitTicks: BigInt(capTicks),
      spotMint: base58Decode(A.wsolMint!)!, quoteMint: base58Decode(A.usdcMint!)!, equityBeforeMaxAtoms: eq, equityAfterMinAtoms: eq - i.maxCost,
    };
  }

  /** Build the transaction instruction list (spec: world.json `transaction.order`). */
  private build(i: LimitInputs, capTicks: number): { ixs: Ix[]; alts: AltTable[] } {
    const w = this.b.w;
    const lots = BigInt(i.lots);
    const inAmount = lots * BigInt(w.market.atomsPerLot);
    const guardMetas = w.guardAccountMetas ?? [];
    const guard = w.addresses.guard as string;
    const pre: Ix = { programId: guard, accounts: guardMetas.map((m) => ({ ...m })), data: Uint8Array.from([IX_PRE, ...encodeParams(this.params(i, capTicks))]) };
    const post: Ix = { programId: guard, accounts: guardMetas.map((m) => ({ ...m })), data: Uint8Array.of(IX_POST) };
    const setup = w.route.setup.map(j64);
    const transfer = setup[1]!;
    new DataView(transfer.data.buffer, transfer.data.byteOffset).setBigUint64(4, inAmount, true);
    const swap = j64(w.route.swap);
    const sd = w.route.patch.swapData;
    const sv = new DataView(swap.data.buffer, swap.data.byteOffset);
    sv.setBigUint64(sd.inAmountU64LE[0], inAmount, true);
    sv.setBigUint64(sd.quotedOutU64LE[0], 0n, true);
    sv.setUint16(sd.slippageBpsU16LE[0], 0, true);
    const tpl = w.phoenixOrder.templates[String(i.lots)] ?? w.phoenixOrder.templates['400'];
    if (!tpl) throw new SandboxError('unsupported_quantity', 'No order template for this quantity.');
    const order = j64(tpl);
    const ov = new DataView(order.data.buffer, order.data.byteOffset);
    ov.setBigUint64(w.phoenixOrder.patch.lotsU64LE[0], lots, true);
    ov.setBigUint64(w.phoenixOrder.patch.priceTicksU64LE[0], BigInt(capTicks), true);
    const ixs = [j64(w.route.computeBudget[0]!), pre, ...setup, swap, j64(w.route.cleanup), order, post];
    const altKey = w.heddleAlt.key;
    const altBytes = new Uint8Array(56 + 32 * w.heddleAlt.addresses.length);
    const av = new DataView(altBytes.buffer);
    av.setUint32(0, 1, true);
    av.setBigUint64(4, 0xffffffffffffffffn, true);
    w.heddleAlt.addresses.forEach((a, k) => altBytes.set(this.pk(a), 56 + 32 * k));
    setAcc(this.svm, { address: altKey, lamports: BigInt(w.heddleAlt.lamports), data: altBytes, owner: ALT_PROGRAM, executable: false });
    return { ixs, alts: [...w.route.alts.map((a) => ({ key: a.key, addresses: a.addresses })), { key: altKey, addresses: w.heddleAlt.addresses }] };
  }
  private pk(a: string): Uint8Array {
    const b = base58Decode(a)!;
    const out = new Uint8Array(32);
    out.set(b, 32 - b.length);
    return out;
  }

  private capFor(lots: number): number {
    const q = this.b.w.quotes.find((x) => x.lots === lots);
    if (!q) throw new SandboxError('unsupported_quantity', 'Unsupported quantity.');
    // After earlier fills the book has moved: allow 30 more ticks (0.30 USD) per committed operation for the authorised worst price.
    return q.generous.capTicks + 30 * this.committed;
  }

  private runTx(i: LimitInputs, capTicks: number, simulate: boolean) {
    const t = performance.now();
    const { ixs, alts } = this.build(i, capTicks);
    this.svm.expireBlockhash();
    const tx = compileV0(this.b.signer, ixs, alts, this.svm.latestBlockhash());
    const buildMs = performance.now() - t;
    const t2 = performance.now();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const kitTx = { messageBytes: tx.messageBytes, signatures: tx.signatures } as any;
    if (simulate) {
      const r = this.svm.simulateTransaction(kitTx);
      const failed = 'err' in r && typeof (r as { err?: unknown }).err === 'function';
      const meta = failed ? (r as unknown as { meta(): ReturnType<LiteSVM['sendTransaction']> & object }).meta() : (r as unknown as { meta(): unknown }).meta();
      return { failed, meta: meta as { logs(): string[]; computeUnitsConsumed(): bigint; signature(): Uint8Array }, tx, buildMs, execMs: performance.now() - t2, post: failed ? [] : (r as unknown as { postAccounts(): { address: string; lamports: bigint; data: Uint8Array }[] }).postAccounts() };
    }
    const r = this.svm.sendTransaction(kitTx);
    const failed = typeof (r as { err?: unknown }).err === 'function';
    const meta = (failed ? (r as unknown as { meta(): unknown }).meta() : r) as { logs(): string[]; computeUnitsConsumed(): bigint; signature(): Uint8Array };
    return { failed, meta, tx, buildMs, execMs: performance.now() - t2, post: [] as { address: string; lamports: bigint; data: Uint8Array }[] };
  }

  private parseLogs(logs: string[]): { pre: DecodedPre | null; receipt: DecodedReceipt | null; guardError: { code: number; name: string } | null; failureText: string | null; rawPre: PreRecord | null; rawReceipt: Receipt | null } {
    let pre = null as DecodedPre | null, receipt = null as DecodedReceipt | null;
    let rawPre = null as PreRecord | null, rawReceipt = null as Receipt | null;
    for (const l of logs) {
      const m = /^Program data: (\S+)$/.exec(l);
      if (!m) continue;
      const bytes = new Uint8Array(Buffer.from(m[1]!, 'base64'));
      if (bytes.length === 96) {
        const d = decodePreRecord(bytes);
        if (d.ok) {
          const p = d.pre;
          rawPre = p;
          pre = { version: p.version, nonce: p.nonce.toString(), slot: p.slot.toString(), spot: p.spot.toString(), perpLots: p.perpLots.toString(), walletQuote: p.walletQuote.toString(), collateral: p.collateral.toString(), quoteBasis: p.quoteBasis.toString(), funding: p.funding.toString(), equity: p.equity.toString(), equityBeforeMax: p.equityBeforeMax.toString() };
        }
      } else if (bytes.length === 192) {
        const d = decodeReceipt(bytes);
        if (d.ok) {
          const r = d.receipt;
          rawReceipt = r;
          receipt = { version: r.version, status: r.status, nonce: r.nonce.toString(), slot: r.slot.toString(), spotBefore: r.spotBefore.toString(), spotAfter: r.spotAfter.toString(), perpBeforeLots: r.perpBeforeLots.toString(), perpAfterLots: r.perpAfterLots.toString(), quoteBefore: r.quoteBefore.toString(), quoteAfter: r.quoteAfter.toString(), spotSoldAtoms: r.spotSoldAtoms.toString(), perpReducedLots: r.perpReducedLots.toString(), atomsPerLot: r.atomsPerLot.toString(), exposureBefore: r.exposureBefore.toString(), exposureAfter: r.exposureAfter.toString(), equityAfter: r.equityAfter.toString(), collateralAfter: r.collateralAfter.toString(), quoteBasisAfter: r.quoteBasisAfter.toString(), fundingAfter: r.fundingAfter.toString(), equityBeforeMax: r.equityBeforeMax.toString(), equityAfterMin: r.equityAfterMin.toString(), quoteMinOut: r.quoteMinOut.toString() };
        }
      }
    }
    const guard = this.b.w.addresses.guard as string;
    let guardError: { code: number; name: string } | null = null;
    let failureText: string | null = null;
    for (const l of logs) {
      const m = /^Program (\S+) failed: (.*)$/.exec(l);
      if (!m) continue;
      const c = /custom program error: 0x([0-9a-f]+)/i.exec(m[2]!);
      if (m[1] === guard && c) {
        const code = parseInt(c[1]!, 16);
        guardError = { code, name: GUARD_ERRORS[code] ?? `Custom(${code})` };
      } else failureText ??= `${m[1]!.slice(0, 8)}…: ${m[2]!.slice(0, 160)}`;
    }
    return { pre, receipt, guardError, failureText, rawPre, rawReceipt };
  }

  quote(i: { strategyId: string; conditionId: string; lots: number; minUsdcAtoms?: bigint; maxCostAtoms?: bigint }): QuoteOut {
    const w = this.b.w;
    const q = w.quotes.find((x) => x.lots === i.lots)!;
    const cap = this.capFor(i.lots);
    // Review numbers: measured now by a dry run (simulation: no state change). The recorded base-world measurement is used for the first op.
    let out0 = BigInt(q.out0), cost0 = BigInt(q.cost0);
    const probeLimits: LimitInputs = { lots: i.lots, minOut: 0n, maxCost: 1_000_000_000n };
    const run = this.runTx(probeLimits, cap, true);
    const parsed = this.parseLogs(run.meta.logs());
    let expectedAfter = this.balances();
    if (parsed.rawReceipt && parsed.rawPre) {
      const r = parsed.rawReceipt, p = parsed.rawPre;
      out0 = r.quoteAfter - r.quoteBefore;
      cost0 = p.equity - r.equityAfter;
      const get = (a: string) => {
        const hit = run.post.find((x) => x.address === a);
        return hit ? { lamports: hit.lamports, data: hit.data } : { lamports: this.lamports(a), data: this.data(a) };
      };
      expectedAfter = this.balancesFrom(get, { perpLots: r.perpAfterLots, collateral: r.collateralAfter, basis: r.quoteBasisAfter, funding: r.fundingAfter, equity: r.equityAfter });
    }
    const head = BigInt(w.limitRules.headroomAtoms);
    const suggested = { minUsdcAtoms: bigStr(out0 > head ? out0 - head : 0n), maxCostAtoms: bigStr(cost0 + head) };
    const minOut = i.minUsdcAtoms ?? BigInt(suggested.minUsdcAtoms);
    const maxCost = i.maxCostAtoms ?? BigInt(suggested.maxCostAtoms);
    return {
      limits: { spotSellAtoms: bigStr(BigInt(i.lots) * BigInt(w.market.atomsPerLot)), perpReduceLots: String(i.lots), minUsdcAtoms: bigStr(minOut), maxCostAtoms: bigStr(maxCost), perpPriceLimitTicks: String(cap), validUntilSlot: bigStr(this.svm.getClock().slot + BigInt(w.limitRules.validForSlots)) },
      suggested, expectedAfter, expectedProceedsAtoms: bigStr(out0), expectedCostAtoms: bigStr(cost0), wouldCommit: !run.failed && minOut <= out0 && maxCost >= cost0,
    };
  }

  execute(i: { strategyId: string; conditionId: string; adversarial?: Adversarial; lots: number; minUsdcAtoms: bigint; maxCostAtoms: bigint }): ExecOut {
    const cond = this.b.conditionCache.get(i.conditionId);
    if (!cond) throw new SandboxError('unknown_condition', 'Unknown market condition.');
    // The authorisation is built from the state at review time, i.e. BEFORE the condition (reviewed state), then the condition lands.
    const cap = this.capFor(i.lots);
    const limits: LimitInputs = { lots: i.lots, minOut: i.minUsdcAtoms, maxCost: i.maxCostAtoms, adversarial: i.adversarial };
    const before = this.balances();
    const saved = cond.accounts.map((a) => {
      const m = this.svm.getAccount(a.address as Address);
      return m.exists ? { address: a.address, lamports: BigInt(m.lamports), data: m.data, owner: String(m.programAddress), executable: m.executable } : { address: a.address, lamports: 0n, data: new Uint8Array(0), owner: SYSTEM, executable: false };
    });
    const savedClock = this.svm.getClock();
    // Build the authorised Pre data against the reviewed state, then apply the condition and send.
    const built = this.build(limits, cap);
    for (const a of cond.accounts) setAcc(this.svm, a);
    if (cond.info.clock) this.setClock(cond.info.clock);
    const t = performance.now();
    this.svm.expireBlockhash();
    const tx = compileV0(this.b.signer, built.ixs, built.alts, this.svm.latestBlockhash());
    const buildMs = performance.now() - t;
    const t2 = performance.now();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = this.svm.sendTransaction({ messageBytes: tx.messageBytes, signatures: tx.signatures } as any);
    const failed = typeof (r as { err?: unknown }).err === 'function';
    const meta = (failed ? (r as unknown as { meta(): unknown }).meta() : r) as { logs(): string[]; computeUnitsConsumed(): bigint; signature(): Uint8Array };
    const execMs = performance.now() - t2;
    const logs = meta.logs();
    const parsed = this.parseLogs(logs);
    if (failed) {
      // A reverted transaction leaves the program accounts untouched; the condition itself was only imagined for this attempt.
      for (const s of saved) setAcc(this.svm, s);
      this.svm.setClock(savedClock);
    } else if (parsed.rawReceipt) {
      const rc = parsed.rawReceipt;
      this.venue = { perpLots: rc.perpAfterLots, collateral: rc.collateralAfter, basis: rc.quoteBasisAfter, funding: rc.fundingAfter, equity: rc.equityAfter };
      this.committed++;
    }
    const sig = b58encode(meta.signature());
    const after = this.balances();
    const out: ExecOut = {
      ok: !failed, sandboxTxId: sig, guardError: parsed.guardError, failureText: parsed.guardError ? null : failed ? parsed.failureText ?? 'Transaction failed' : null,
      computeUnits: meta.computeUnitsConsumed().toString(), txBytes: tx.size, logs, preRecord: parsed.pre, receipt: parsed.receipt, before, after, timingsMs: { build: buildMs, execute: execMs },
    };
    this.hist.push({ opIndex: this.hist.length, outcome: failed ? 'reverted' : 'committed', guardError: parsed.guardError, lots: i.lots, conditionId: i.conditionId, sandboxTxId: sig });
    return out;
  }
}

export class LiteSvmEngine implements Engine {
  private b: Bundle;
  constructor(b: Bundle) {
    this.b = b;
  }
  conditions(): ConditionInfo[] {
    return this.b.conditionsMeta;
  }
  strategies(): StrategyInfo[] {
    return [{ id: 'sol-hedge', label: 'SOL spot short-hedge (matched component)', lotsOptions: this.b.w.quotes.map((q) => q.lots) }];
  }
  signer(): string {
    return this.b.signer.publicKey;
  }
  hasBaseWorld(id: string): boolean {
    return id === 'base';
  }
  defaultBaseWorld(): string {
    return 'base';
  }
  replay(_base: string, ops: Op[]): EngineWorld {
    const w = new SandboxWorld(this.b);
    for (const o of ops) w.execute({ strategyId: o.strategyId, conditionId: o.conditionId, adversarial: o.adversarial, lots: o.lots, minUsdcAtoms: BigInt(o.minUsdcAtoms), maxCostAtoms: BigInt(o.maxCostAtoms) });
    return w;
  }
}

let bundle: Bundle | null = null;
export function loadEngine(dir: string): Promise<Engine> {
  const data = process.env.HEDDLE_SANDBOX_DATA ?? join(process.cwd(), 'sandbox-data');
  bundle ??= new Bundle(dir, join(data, 'programs'), join(data, 'heddle_guard.so'));
  return Promise.resolve(new LiteSvmEngine(bundle));
}
