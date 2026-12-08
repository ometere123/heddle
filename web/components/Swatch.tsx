import { describeSwatch, drawSwatch, type Swatch as SwatchModel } from '@/lib/swatch';

/** One woven cloth. Identity is the hash; the outcome is the flaw. Pure SVG, no script. */
export function SwatchSvg({ swatch, verdictLabel, size = 72, decorative = false }: { swatch: SwatchModel; verdictLabel: string; size?: number; decorative?: boolean }) {
  const d = drawSwatch(swatch);
  return (
    <svg
      className="swatch"
      width={size}
      height={size}
      viewBox={`0 0 ${d.size} ${d.size}`}
      shapeRendering="crispEdges"
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': describeSwatch(swatch, verdictLabel) })}
    >
      {d.paths.map((p) => (
        <path key={p.cls} className={p.cls} d={p.d} />
      ))}
      {d.rects.map((r, i) => (
        <rect key={i} className={r.cls} x={r.x} y={r.y} width={r.w} height={r.h} />
      ))}
      {d.stray ? <path className="sw-stray" d={d.stray} /> : null}
    </svg>
  );
}
