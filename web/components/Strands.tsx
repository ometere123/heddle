import type { CSSProperties } from 'react';

/**
 * The loom: spot (indigo) and perp (madder) threads hang from one heddle bar. Thread length is the position size.
 * Drawn threads are solid where the two legs are matched and dashed where one leg is longer: that slack IS the net exposure.
 * Motion is driven by CSS custom properties (--weave, or --ws/--wp when the bar is cut), so a parent can drive it
 * from a hold gesture without re-rendering. Lengths are display ratios only: no financial value is computed here.
 */
export interface StrandsProps {
  spot: { from: number; to: number };
  perp: { from: number; to: number };
  /** Scale: the length that fills a full thread. Defaults to the largest value given. */
  max?: number;
  compact?: boolean;
  /** Two independent bars (cut the heddle). */
  cut?: boolean;
  /** Draw dotted "after" ticks at the `to` lengths. */
  ticks?: boolean;
  label: string;
  className?: string;
  style?: CSSProperties;
}

const N = 8;
const STEP = 12;
const SPOT_X0 = 62;
const PERP_X0 = 210;

export function Strands({ spot, perp, max, compact = false, cut = false, ticks = false, label, className = '', style }: StrandsProps) {
  const m = max ?? Math.max(spot.from, spot.to, perp.from, perp.to, 1);
  const f = (v: number) => (m > 0 ? Math.max(0, Math.min(1, v / m)) : 0);
  const BAR_Y = 30;
  const T0 = BAR_Y + 14;
  const L = compact ? 84 : 124;
  const H = T0 + L + 18;
  const xs = (x0: number) => Array.from({ length: N }, (_, i) => x0 + i * STEP);
  const css = {
    '--sf': f(spot.from),
    '--st': f(spot.to),
    '--pf': f(perp.from),
    '--pt': f(perp.to),
    '--t0': `${T0}px`,
    '--L': `${L}px`,
    ...style,
  } as CSSProperties;
  const thread = (x: number) => <line key={x} x1={x} x2={x} y1={T0} y2={T0 + L} />;
  return (
    <svg className={`strands ${className}`} viewBox={`0 0 360 ${H}`} role="img" aria-label={label} style={css} preserveAspectRatio="xMidYMin meet">
      <text className="strands__label strands__label--spot" x={SPOT_X0 + ((N - 1) * STEP) / 2} y="13" textAnchor="middle">SPOT</text>
      <text className="strands__label strands__label--perp" x={PERP_X0 + ((N - 1) * STEP) / 2} y="13" textAnchor="middle">PERP</text>
      {cut ? (
        <>
          <rect className="strands__bar strands__bar--ws" x="28" y={BAR_Y} width="146" height="10" rx="5" />
          <rect className="strands__bar strands__bar--wp" x="186" y={BAR_Y} width="146" height="10" rx="5" />
        </>
      ) : (
        <rect className="strands__bar" x="28" y={BAR_Y} width="304" height="10" rx="5" />
      )}
      <g className="strand strand--spot">
        <g className="strand__matched strand__matched--spot">{xs(SPOT_X0).map(thread)}</g>
        <g className="strand__slack strand__slack--spot">{xs(SPOT_X0).map(thread)}</g>
      </g>
      <g className="strand strand--perp">
        <g className="strand__matched strand__matched--perp">{xs(PERP_X0).map(thread)}</g>
        <g className="strand__slack strand__slack--perp">{xs(PERP_X0).map(thread)}</g>
      </g>
      {ticks ? (
        <g className="strands__ticks" aria-hidden="true">
          <line x1={SPOT_X0 - 8} x2={SPOT_X0 + (N - 1) * STEP + 8} y1={T0 + L * f(spot.to)} y2={T0 + L * f(spot.to)} />
          <line x1={PERP_X0 - 8} x2={PERP_X0 + (N - 1) * STEP + 8} y1={T0 + L * f(perp.to)} y2={T0 + L * f(perp.to)} />
        </g>
      ) : null}
    </svg>
  );
}
