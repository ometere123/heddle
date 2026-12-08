/** Request handling for /api/sandbox/*: sessions, authorisation, replay protection, orchestration. Engine-agnostic. */
import type {
  ApiError, AuthorisationFields, Balances, Disclosure, ExecuteRequest, ExecuteResponse, ExecuteSummary,
  QuoteRequest, QuoteResponse, SandboxErrorCode, SessionResponse, SessionState,
} from './contract.ts';
import { PROVENANCE } from './contract.ts';
import type { Engine } from './engine-types.ts';
import { AUTH_DOMAIN, authMessage, verifyWalletSignature } from './auth.ts';
import { isSolanaAddress } from '../base58.ts';
import { MAX_OPS, newSession, signSession, verifySession, type Op, type SessionPayload } from './session.ts';

export const AUTH_TTL_MS = 5 * 60 * 1000;

export class SandboxError extends Error {
  code: SandboxErrorCode;
  status: number;
  constructor(code: SandboxErrorCode, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export const errBody = (e: SandboxError): ApiError => ({ ok: false, error: { code: e.code, message: e.message } });

const U64 = /^(0|[1-9][0-9]{0,19})$/;
function u64(v: unknown, name: string): bigint {
  if (typeof v !== 'string' || !U64.test(v)) throw new SandboxError('bad_request', `${name} must be a decimal string`);
  const n = BigInt(v);
  if (n > 0xffffffffffffffffn) throw new SandboxError('bad_request', `${name} out of range`);
  return n;
}
function str(v: unknown, name: string, max = 64): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max || !/^[\w.:-]+$/.test(v)) throw new SandboxError('bad_request', `${name} invalid`);
  return v;
}

export function disclosure(engine: Engine): Disclosure {
  return {
    provenance: PROVENANCE,
    statement:
      'Sandbox: a fresh execution of the real Heddle guard and the real Jupiter, Orca Whirlpool and Phoenix program binaries inside LiteSVM on this server, ' +
      'against a recorded account snapshot. It is not a live cluster and no real funds move. The transaction id is a LiteSVM signature and has no public explorer.',
    sandboxSigner: engine.signer(),
    authorisationNote:
      'A wallet message signature authorises this sandbox operation only; the disclosed sandbox signer signs the LiteSVM transaction. Guest mode needs no signature.',
  };
}

function summaries(world: { balances(): Balances; history(): ExecuteSummary[] }, p: SessionPayload): SessionState {
  return {
    sessionId: p.sid, opIndex: p.ops.length, maxOps: MAX_OPS, expiresAt: p.exp, guest: p.wallet === null, wallet: p.wallet,
    baseWorld: p.baseWorld, balances: world.balances(), history: world.history(),
  };
}

/** History is part of the signed payload via ops; summaries are recomputed on replay. */
function replayAll(engine: Engine, p: SessionPayload): { world: ReturnType<Engine['replay']> } {
  return { world: engine.replay(p.baseWorld, p.ops) };
}

function open(token: unknown): SessionPayload {
  const v = verifySession(token);
  if (!v.ok) {
    if (v.reason === 'expired') throw new SandboxError('session_expired', 'Session expired; start a new one.', 401);
    throw new SandboxError('bad_session', 'Session token is invalid.', 401);
  }
  return v.payload;
}

export function createSession(engine: Engine, body: Record<string, unknown>): SessionResponse {
  const mode = body.mode === 'wallet' ? 'wallet' : 'guest';
  let wallet: string | null = null;
  if (mode === 'wallet') {
    if (typeof body.wallet !== 'string' || !isSolanaAddress(body.wallet)) throw new SandboxError('bad_request', 'wallet must be a base58 public key');
    wallet = body.wallet;
  }
  const baseWorld = body.baseWorld === undefined ? engine.defaultBaseWorld() : str(body.baseWorld, 'baseWorld');
  if (!engine.hasBaseWorld(baseWorld)) throw new SandboxError('bad_request', 'unknown baseWorld');
  return sessionResponse(engine, newSession(baseWorld, wallet));
}

function sessionResponse(engine: Engine, p: SessionPayload): SessionResponse {
  const { world } = replayAll(engine, p);
  return {
    ok: true, token: signSession(p), state: summaries(world, p), conditions: engine.conditions(p.baseWorld),
    strategies: engine.strategies(p.baseWorld), disclosure: disclosure(engine),
  };
}

export function resetSession(engine: Engine, body: Record<string, unknown>): SessionResponse {
  const p = open(body.token);
  return sessionResponse(engine, newSession(p.baseWorld, p.wallet));
}

interface Checked { strategyId: string; conditionId: string; lots: number }
function checkInputs(engine: Engine, p: SessionPayload, b: Record<string, unknown>): Checked {
  const strategyId = str(b.strategyId, 'strategyId');
  const conditionId = str(b.conditionId, 'conditionId');
  const strat = engine.strategies(p.baseWorld).find((s) => s.id === strategyId);
  if (!strat) throw new SandboxError('unsupported_account', 'Unknown or unsupported strategy/account. Heddle refuses accounts outside its eligibility model.', 422);
  if (!engine.conditions(p.baseWorld).some((c) => c.id === conditionId)) throw new SandboxError('unknown_condition', 'Unknown market condition.');
  const lots = b.lots;
  if (typeof lots !== 'number' || !Number.isInteger(lots) || !strat.lotsOptions.includes(lots)) {
    throw new SandboxError('unsupported_quantity', `lots must be one of ${strat.lotsOptions.join(', ')}`);
  }
  return { strategyId, conditionId, lots };
}

export function quote(engine: Engine, body: QuoteRequest & Record<string, unknown>, now = Date.now()): QuoteResponse {
  const p = open(body.token);
  if (p.ops.length >= MAX_OPS) throw new SandboxError('op_limit', `Session is limited to ${MAX_OPS} operations; reset to continue.`, 409);
  const c = checkInputs(engine, p, body);
  const minOut = body.minUsdcAtoms === undefined ? undefined : u64(body.minUsdcAtoms, 'minUsdcAtoms');
  const maxCost = body.maxCostAtoms === undefined ? undefined : u64(body.maxCostAtoms, 'maxCostAtoms');
  const { world } = replayAll(engine, p);
  const before = world.balances();
  const q = world.quote({ ...c, minUsdcAtoms: minOut, maxCostAtoms: maxCost });
  let authorisation: QuoteResponse['authorisation'] = null;
  if (p.wallet) {
    const fields: AuthorisationFields = {
      sessionId: p.sid, opIndex: p.ops.length, strategyId: c.strategyId, lots: c.lots, minUsdcAtoms: q.limits.minUsdcAtoms,
      maxCostAtoms: q.limits.maxCostAtoms, conditionId: c.conditionId, nonce: p.nonce, expiresAt: now + AUTH_TTL_MS,
    };
    authorisation = { message: authMessage(fields), fields, expiresAt: fields.expiresAt, nonce: fields.nonce };
  }
  return {
    ok: true, opIndex: p.ops.length, conditionId: c.conditionId, lots: c.lots, limits: q.limits, suggested: q.suggested, before,
    expectedAfter: q.expectedAfter, expectedProceedsAtoms: q.expectedProceedsAtoms, expectedCostAtoms: q.expectedCostAtoms,
    equityBeforeAtoms: before.equityAtoms, wouldCommit: q.wouldCommit, authorisation, disclosure: disclosure(engine),
  };
}

export function execute(engine: Engine, body: ExecuteRequest & Record<string, unknown>, now = Date.now()): ExecuteResponse {
  const t0 = performance.now();
  const p = open(body.token);
  if (typeof body.opIndex !== 'number' || body.opIndex !== p.ops.length) {
    throw new SandboxError('replay_rejected', `opIndex ${String(body.opIndex)} was already used or is out of order (expected ${p.ops.length}).`, 409);
  }
  if (p.ops.length >= MAX_OPS) throw new SandboxError('op_limit', `Session is limited to ${MAX_OPS} operations; reset to continue.`, 409);
  const c = checkInputs(engine, p, body);
  const minOut = u64(body.minUsdcAtoms, 'minUsdcAtoms');
  const maxCost = u64(body.maxCostAtoms, 'maxCostAtoms');
  const adv = body.adversarial === undefined ? undefined : body.adversarial === 'expired' || body.adversarial === 'stale_spot' ? body.adversarial : null;
  if (adv === null) throw new SandboxError('bad_request', 'adversarial must be expired or stale_spot');

  if (p.wallet) {
    const a = body.authorisation;
    if (!a || typeof a !== 'object') throw new SandboxError('auth_required', 'Wallet mode requires a signMessage authorisation.', 401);
    const { signatureB64, nonce, expiresAt } = a;
    if (typeof signatureB64 !== 'string' || typeof nonce !== 'string' || typeof expiresAt !== 'number') throw new SandboxError('auth_invalid', 'Malformed authorisation.', 401);
    if (expiresAt < now) throw new SandboxError('auth_expired', 'Authorisation expired; request a new quote.', 401);
    if (nonce !== p.nonce) throw new SandboxError('auth_mismatch', 'Authorisation nonce does not belong to this session.', 401);
    const msg = authMessage({
      sessionId: p.sid, opIndex: p.ops.length, strategyId: c.strategyId, lots: c.lots, minUsdcAtoms: minOut.toString(), maxCostAtoms: maxCost.toString(),
      conditionId: c.conditionId, nonce, expiresAt,
    });
    if (!verifyWalletSignature(p.wallet, msg, signatureB64)) throw new SandboxError('auth_mismatch', `Signature does not match the ${AUTH_DOMAIN} message for these inputs.`, 401);
  }

  const tReplay = performance.now();
  const { world } = replayAll(engine, p);
  const replayMs = performance.now() - tReplay;
  const r = world.execute({ ...c, adversarial: adv, minUsdcAtoms: minOut, maxCostAtoms: maxCost });
  const op: Op = { strategyId: c.strategyId, conditionId: c.conditionId, lots: c.lots, minUsdcAtoms: minOut.toString(), maxCostAtoms: maxCost.toString(), ...(adv ? { adversarial: adv } : {}) };
  const next: SessionPayload = { ...p, ops: [...p.ops, op] };
  const bigint = (s: string) => BigInt(s);
  const d = {
    spotLamports: (bigint(r.after.spotLamports) - bigint(r.before.spotLamports)).toString(),
    perpLots: (bigint(r.after.perpLots) - bigint(r.before.perpLots)).toString(),
    usdcAtoms: (bigint(r.after.usdcAtoms) - bigint(r.before.usdcAtoms)).toString(),
    equityAtoms: (bigint(r.after.equityAtoms) - bigint(r.before.equityAtoms)).toString(),
  };
  const summary: ExecuteSummary = {
    opIndex: p.ops.length, outcome: r.ok ? 'committed' : 'reverted', guardError: r.guardError, lots: c.lots, conditionId: c.conditionId, sandboxTxId: r.sandboxTxId,
  };
  return {
    ok: true, token: signSession(next), outcome: summary.outcome, provenance: PROVENANCE, sandboxTxId: r.sandboxTxId, guardError: r.guardError,
    failureText: r.failureText, computeUnits: r.computeUnits, txBytes: r.txBytes, logs: r.logs, preRecord: r.preRecord, receipt: r.receipt,
    before: r.before, after: r.after, actualCostAtoms: (-bigint(d.equityAtoms)).toString(), actualProceedsAtoms: d.usdcAtoms, deltas: d,
    state: summaries(world, next), timingsMs: { replay: replayMs, build: r.timingsMs.build, execute: r.timingsMs.execute, total: performance.now() - t0 },
    disclosure: disclosure(engine),
  };
}
