/**
 * Strategy classification: is this portfolio one Heddle may offer an unwind for?
 * Heddle never assumes that every holding and every short belong together: the user confirms the pairing,
 * and anything outside the supported shape yields "Not supported yet" plus the specific reason (no action).
 */
export interface PortfolioFacts {
  /** SOL spot in atoms (1e9 per SOL). */
  spotAtoms: bigint;
  /** Signed Phoenix SOL-PERP base lots (negative = short). */
  perpLots: bigint;
  atomsPerLot: bigint;
  /** Net lots in every other Phoenix market (0 = none). */
  otherPerpLots: bigint;
  /** null/undefined = unknown (not checked). */
  restingOrders?: boolean | null;
  isolatedChild?: boolean | null;
  spotCollateral?: boolean | null;
}

export type ReasonCode = 'no_perp' | 'long_perp' | 'no_spot' | 'other_markets' | 'resting_orders' | 'isolated_child' | 'spot_collateral';
export interface Reason {
  code: ReasonCode;
  title: string;
  detail: string;
}

export interface StrategySupported {
  supported: true;
  spotAtoms: bigint;
  /** Signed SOL-equivalent of the perp position (negative = short). */
  perpAtoms: bigint;
  /** The component that is hedged: min(spot, |short|). The only part an unwind may touch. */
  matchedAtoms: bigint;
  /** Spot above the hedge: stays yours, untouched. */
  unmatchedSpotAtoms: bigint;
  netAtoms: bigint;
}
export interface StrategyUnsupported {
  supported: false;
  reasons: Reason[];
}

const REASONS: Record<ReasonCode, Reason> = {
  no_perp: { code: 'no_perp', title: 'No SOL-PERP position', detail: 'There is no perp position to reduce, so there is no hedge to unwind.' },
  long_perp: { code: 'long_perp', title: 'The SOL-PERP position is long', detail: 'Heddle reduces a short perp that hedges spot SOL. A long perp is not a hedge for spot.' },
  no_spot: { code: 'no_spot', title: 'No spot SOL to sell', detail: 'The spot leg of the hedge would have nothing to sell.' },
  other_markets: { code: 'other_markets', title: 'Positions in other markets', detail: 'The Phoenix account also holds positions in other markets. Heddle cannot yet prove they are unaffected.' },
  resting_orders: { code: 'resting_orders', title: 'Resting orders', detail: 'Open limit orders could change the position between review and execution.' },
  isolated_child: { code: 'isolated_child', title: 'Isolated child account', detail: 'The perp position sits in an isolated child account, which this build does not handle.' },
  spot_collateral: { code: 'spot_collateral', title: 'Spot SOL used as collateral inside Phoenix', detail: 'Selling the spot would also change your margin, which this build does not model.' },
};

/** Static list for the "Not supported yet" disclosure (every entry is a refusal reason above). */
export const UNSUPPORTED_CATALOG: Reason[] = [REASONS.long_perp, REASONS.other_markets, REASONS.resting_orders, REASONS.isolated_child, REASONS.spot_collateral];

export function classifyStrategy(f: PortfolioFacts): StrategySupported | StrategyUnsupported {
  const reasons: Reason[] = [];
  if (f.perpLots === 0n) reasons.push(REASONS.no_perp);
  else if (f.perpLots > 0n) reasons.push(REASONS.long_perp);
  if (f.spotAtoms <= 0n) reasons.push(REASONS.no_spot);
  if (f.otherPerpLots !== 0n) reasons.push(REASONS.other_markets);
  if (f.restingOrders === true) reasons.push(REASONS.resting_orders);
  if (f.isolatedChild === true) reasons.push(REASONS.isolated_child);
  if (f.spotCollateral === true) reasons.push(REASONS.spot_collateral);
  if (reasons.length > 0) return { supported: false, reasons };
  const perpAtoms = f.perpLots * f.atomsPerLot;
  const short = -perpAtoms;
  const matched = f.spotAtoms < short ? f.spotAtoms : short;
  return { supported: true, spotAtoms: f.spotAtoms, perpAtoms, matchedAtoms: matched, unmatchedSpotAtoms: f.spotAtoms - matched, netAtoms: f.spotAtoms + perpAtoms };
}
