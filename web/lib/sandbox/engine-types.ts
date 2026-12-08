/** What the service layer needs from an execution engine (the LiteSVM engine in engine.ts, or a stub in tests). */
import type { Balances, ConditionInfo, DecodedPre, DecodedReceipt, ExecuteSummary, Limits, StrategyInfo } from './contract.ts';
import type { Adversarial, Op } from './session.ts';

export interface EngineWorld {
  balances(): Balances;
  /** Dry-run a quote on a throw-away copy; never mutates this world. */
  quote(i: { strategyId: string; conditionId: string; lots: number; minUsdcAtoms?: bigint; maxCostAtoms?: bigint }): QuoteOut;
  /** Execute for real on this world (state advances on commit only). */
  execute(i: { strategyId: string; conditionId: string; adversarial?: Adversarial; lots: number; minUsdcAtoms: bigint; maxCostAtoms: bigint }): ExecOut;
  /** Summaries of ops replayed so far (for the UI history). */
  history(): ExecuteSummary[];
}

export interface QuoteOut {
  limits: Limits;
  suggested: { minUsdcAtoms: string; maxCostAtoms: string };
  expectedAfter: Balances;
  expectedProceedsAtoms: string;
  expectedCostAtoms: string;
  wouldCommit: boolean;
}

export interface ExecOut {
  ok: boolean;
  sandboxTxId: string;
  guardError: { code: number; name: string } | null;
  failureText: string | null;
  computeUnits: string;
  txBytes: number;
  logs: string[];
  preRecord: DecodedPre | null;
  receipt: DecodedReceipt | null;
  before: Balances;
  after: Balances;
  timingsMs: { build: number; execute: number };
}

export interface Engine {
  conditions(baseWorld: string): ConditionInfo[];
  strategies(baseWorld: string): StrategyInfo[];
  signer(): string;
  hasBaseWorld(id: string): boolean;
  defaultBaseWorld(): string;
  /** Deterministically rebuild a world from `base` by replaying `ops`. */
  replay(base: string, ops: Op[]): EngineWorld;
}
