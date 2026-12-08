/**
 * Typed contract of the hosted sandbox API (/api/sandbox/*). Documented in docs/SANDBOX-API.md.
 * All 64-bit quantities are decimal STRINGS (JSON has no u64/i64). Everything here is `litesvm-local` provenance:
 * a fresh execution of the real Heddle guard, Jupiter v6, Orca Whirlpool and Phoenix binaries inside LiteSVM on the
 * server. It is NOT a public-cluster transaction: `sandboxTxId` has no explorer link and must never be rendered as one.
 */
export const PROVENANCE = 'litesvm-local' as const;
export type Provenance = typeof PROVENANCE;

export type ApiError = {
  ok: false;
  error: { code: SandboxErrorCode; message: string };
};
export type SandboxErrorCode =
  | 'bad_request' | 'bad_session' | 'session_expired' | 'rate_limited' | 'op_limit' | 'replay_rejected'
  | 'auth_required' | 'auth_invalid' | 'auth_expired' | 'auth_mismatch' | 'unknown_condition' | 'unsupported_quantity'
  | 'unsupported_account' | 'engine_unavailable' | 'internal';

export interface Disclosure {
  provenance: Provenance;
  /** Plain statement the UI must show near any result. */
  statement: string;
  /** Public key of the disclosed sandbox signer. Its key is public by design; it holds only simulated funds. */
  sandboxSigner: string;
  authorisationNote: string;
}

export interface ConditionInfo {
  id: string;
  label: string;
  description: string;
  /** Expected outcome class when executing with a fresh, matching authorisation. */
  adverse: boolean;
}

export interface StrategyInfo {
  id: string;
  label: string;
  /** Allowed reduce quantities in perp lots (1 lot = 0.01 SOL). */
  lotsOptions: number[];
}

export interface Balances {
  /** wallet + wSOL ATA + USDC ATA lamports (the guard's spot exposure measure), lamports. */
  spotLamports: string;
  walletLamports: string;
  wsolAtaLamports: string;
  usdcAtoms: string;
  perpLots: string;
  /** Phoenix collateral (USDC atoms == quote lots). */
  collateralAtoms: string;
  quoteBasisAtoms: string;
  fundingAtoms: string;
  /** Equity A = wallet USDC + collateral + quote basis + unsettled funding (USDC atoms). */
  equityAtoms: string;
  /** Net directional exposure in base atoms: spot + perp_lots * 10_000_000. */
  exposureAtoms: string;
}

export interface SessionState {
  sessionId: string;
  opIndex: number; // number of executed ops == index the NEXT op must use
  maxOps: number;
  expiresAt: number;
  guest: boolean;
  wallet: string | null;
  baseWorld: string;
  balances: Balances;
  history: ExecuteSummary[];
}

export interface SessionResponse {
  ok: true;
  token: string;
  state: SessionState;
  conditions: ConditionInfo[];
  strategies: StrategyInfo[];
  disclosure: Disclosure;
}

export interface UserInputs {
  token: string;
  strategyId: string;
  /**
   * Market condition that happens AFTER review and BEFORE the transaction lands (`none` = nothing moves).
   * The review (quote) is always measured on the state as it is now; the condition is applied only at execution.
   */
  conditionId: string;
  lots: number;
  /** Minimum USDC received, atoms (6 decimals). Omit in /quote to get the suggested default. */
  minUsdcAtoms?: string;
  /** Maximum combined unwind cost, USDC atoms. Omit in /quote to get the suggested default. */
  maxCostAtoms?: string;
}

export type QuoteRequest = UserInputs;

export interface Limits {
  /** Spot sold, lamports of SOL. */
  spotSellAtoms: string;
  perpReduceLots: string;
  minUsdcAtoms: string;
  maxCostAtoms: string;
  /** Worst perp price authorised, Phoenix ticks. */
  perpPriceLimitTicks: string;
  validUntilSlot: string;
}

export interface QuoteResponse {
  ok: true;
  opIndex: number;
  conditionId: string;
  lots: number;
  limits: Limits;
  /** Suggested limits derived from the measured quote (min proceeds with margin, cost bound with margin). */
  suggested: { minUsdcAtoms: string; maxCostAtoms: string };
  before: Balances;
  /** Predicted final state if the quoted execution commits (from a dry run on a throw-away copy of the session world). */
  expectedAfter: Balances;
  expectedProceedsAtoms: string;
  /** Predicted combined cost A_before - A_after, USDC atoms. */
  expectedCostAtoms: string;
  equityBeforeAtoms: string;
  /** Would the guard accept these limits against this quote? false => UI should warn before the user signs. */
  wouldCommit: boolean;
  /** Message for a wallet `signMessage` authorisation (wallet mode). `null` in guest mode. */
  authorisation: { message: string; fields: AuthorisationFields; expiresAt: number; nonce: string } | null;
  disclosure: Disclosure;
}

export interface AuthorisationFields {
  sessionId: string;
  opIndex: number;
  strategyId: string;
  lots: number;
  minUsdcAtoms: string;
  maxCostAtoms: string;
  conditionId: string;
  nonce: string;
  expiresAt: number;
}

export interface ExecuteRequest extends UserInputs {
  minUsdcAtoms: string;
  maxCostAtoms: string;
  /** Must equal the session's current opIndex (replay protection). */
  opIndex: number;
  /** Judge-only: build a stale authorisation (`expired`: valid_until_slot already past; `stale_spot`: reviewed spot balance off by 0.001 SOL). The guard must reject it. */
  adversarial?: 'expired' | 'stale_spot';
  /** Wallet mode only: ed25519 signMessage signature (base64) over the quote's `authorisation.message`, plus its fields. */
  authorisation?: { signatureB64: string; nonce: string; expiresAt: number };
}

export type Outcome = 'committed' | 'reverted';

export interface ExecuteSummary {
  opIndex: number;
  outcome: Outcome;
  guardError: { code: number; name: string } | null;
  lots: number;
  conditionId: string;
  sandboxTxId: string;
}

export interface DecodedPre {
  version: number; nonce: string; slot: string; spot: string; perpLots: string; walletQuote: string;
  collateral: string; quoteBasis: string; funding: string; equity: string; equityBeforeMax: string;
}
export interface DecodedReceipt {
  version: number; status: number; nonce: string; slot: string; spotBefore: string; spotAfter: string;
  perpBeforeLots: string; perpAfterLots: string; quoteBefore: string; quoteAfter: string; spotSoldAtoms: string;
  perpReducedLots: string; atomsPerLot: string; exposureBefore: string; exposureAfter: string; equityAfter: string;
  collateralAfter: string; quoteBasisAfter: string; fundingAfter: string; equityBeforeMax: string;
  equityAfterMin: string; quoteMinOut: string;
}

export interface ExecuteResponse {
  ok: true;
  /** New token to use for the next operation (state is replayed from it). On revert the token is still advanced (the failed attempt is recorded) so the same authorisation cannot be replayed. */
  token: string;
  outcome: Outcome;
  provenance: Provenance;
  /** LiteSVM transaction signature. NOT a public-cluster signature; there is no explorer for it. */
  sandboxTxId: string;
  guardError: { code: number; name: string } | null;
  /** Raw failure text when the failing program is not the guard (e.g. Jupiter slippage). */
  failureText: string | null;
  computeUnits: string;
  txBytes: number;
  logs: string[];
  preRecord: DecodedPre | null;
  receipt: DecodedReceipt | null;
  before: Balances;
  after: Balances;
  /** Actual combined cost A_before - A_after (USDC atoms), also on revert (then 0 because nothing changed). */
  actualCostAtoms: string;
  actualProceedsAtoms: string;
  /** Per-leg changes actually applied (all zero on revert). */
  deltas: { spotLamports: string; perpLots: string; usdcAtoms: string; equityAtoms: string };
  state: SessionState;
  timingsMs: { replay: number; build: number; execute: number; total: number };
  disclosure: Disclosure;
}

export type ResetResponse = SessionResponse;

export type QuoteResult = QuoteResponse | ApiError;
export type ExecuteResult = ExecuteResponse | ApiError;
export type SessionResult = SessionResponse | ApiError;
