/**
 * Swatches: the deterministic "cloth" drawn for every execution record (spec "heddle.swatch/1").
 *
 *   seed   = "HDDL-SWATCH/1|" + material + "|" + scenarioId + "|" + lane
 *            material = the receipt hex when the guard emitted one, else "nr:" + the tx log hashes
 *   digest = SHA-256(utf8(seed))                                  (re-derivable in any browser)
 *   cloth  = 12 x 12 grid. digest bits pick the weave (plain / twill 2-2 / basket 2-2 / twill 2-1),
 *            its phase, and one of 4 dye shades for every warp (spot) and weft (perp) thread.
 *   flaws  = derived from the OUTCOME, not from the hash:
 *            - exposure_leak        -> madder "snag" floats (long exposed threads); vertical when the spot leg
 *                                      moved too far (net more short), horizontal when the perp leg did (net more long);
 *                                      count and length grow with |leak| / authorised size
 *            - unauthorized_change  -> weld "slub": a short crossed float in both directions
 *            - other-market lots    -> a diagonal stray thread
 *            - nothing landed       -> "bare warp": the cloth was never woven (threads only, no weft)
 *   So identity is a hash; the outcome is a visible flaw. Same input -> same pixels.
 */
import { sha256Bytes } from './sha.ts';
import { bytesToHex } from './hex.ts';

export const SWATCH_N = 12;
export const SWATCH_SPEC = 'HDDL-SWATCH/1';
export type Weave = 'plain' | 'twill' | 'basket' | 'twill21';
const WEAVES: Weave[] = ['plain', 'twill', 'basket', 'twill21'];

export interface SwatchInput {
  /** Receipt hex when present, else `nr:` + comma-joined tx log hashes (see `swatchMaterial`). */
  material: string;
  scenarioId: string;
  lane: string;
  verdict: string;
  outcome: string;
  /** Signed exposure delta in atoms (after - before). */
  leakAtoms: bigint;
  /** Authorised unwind size in atoms (severity scale). */
  scaleAtoms: bigint;
  /** Net lots opened in other Phoenix markets (0 = none). */
  strayLots: bigint;
}

export interface SwatchFlaw {
  axis: 'warp' | 'weft';
  line: number;
  from: number;
  len: number;
  tone: 'snag' | 'slub';
}

export interface Swatch {
  n: number;
  seed: string;
  digest: string;
  weave: Weave;
  phase: number;
  warp: number[];
  weft: number[];
  /** over[r * n + c] === true when the warp (vertical) thread is on top at that crossing. */
  over: boolean[];
  bare: boolean;
  flaws: SwatchFlaw[];
  stray: boolean;
}

export function swatchSeed(i: Pick<SwatchInput, 'material' | 'scenarioId' | 'lane'>): string {
  return `${SWATCH_SPEC}|${i.material}|${i.scenarioId}|${i.lane}`;
}

export function swatchMaterial(receiptHex: string | null, logHashes: string[]): string {
  return receiptHex ?? `nr:${logHashes.join(',')}`;
}

function overAt(weave: Weave, phase: number, r: number, c: number): boolean {
  switch (weave) {
    case 'plain':
      return (r + c + phase) % 2 === 0;
    case 'twill':
      return (r + c + phase) % 4 < 2;
    case 'basket':
      return (Math.floor(r / 2) + Math.floor(c / 2) + phase) % 2 === 0;
    case 'twill21':
      return (r + c + phase) % 3 < 2;
  }
}

const abs = (v: bigint) => (v < 0n ? -v : v);

export function generateSwatch(input: SwatchInput): Swatch {
  const n = SWATCH_N;
  const seed = swatchSeed(input);
  const d = sha256Bytes(seed);
  const b = (i: number) => d[i] ?? 0;
  const weave = WEAVES[b(0) & 3] ?? 'plain';
  const phase = (b(0) >> 2) & 3;
  const warp = Array.from({ length: n }, (_, j) => (b(1 + (j >> 2)) >> ((j & 3) * 2)) & 3);
  const weft = Array.from({ length: n }, (_, j) => (b(4 + (j >> 2)) >> ((j & 3) * 2)) & 3);
  const over: boolean[] = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) over.push(overAt(weave, phase, r, c));

  const bare = input.outcome === 'reverted';
  const flaws: SwatchFlaw[] = [];
  if (input.verdict === 'exposure_leak' && input.leakAtoms !== 0n) {
    const scale = input.scaleAtoms > 0n ? input.scaleAtoms : abs(input.leakAtoms);
    const sev = Number(abs(input.leakAtoms) * 1000n > scale * 1000n ? 1000n : (abs(input.leakAtoms) * 1000n) / scale); // 0..1000
    const count = 1 + Math.min(3, Math.floor(sev / 300));
    const len = Math.min(n - 1, 5 + Math.floor((sev * 6) / 1000));
    const axis: 'warp' | 'weft' = input.leakAtoms < 0n ? 'warp' : 'weft';
    const used = new Set<number>();
    for (let i = 0; i < count; i++) {
      let line = b(7 + 2 * i) % n;
      while (used.has(line)) line = (line + 1) % n;
      used.add(line);
      flaws.push({ axis, line, from: b(8 + 2 * i) % (n - len + 1), len, tone: 'snag' });
    }
  } else if (input.verdict === 'unauthorized_change') {
    flaws.push({ axis: 'warp', line: b(7) % n, from: b(8) % (n - 4 + 1), len: 4, tone: 'slub' });
    flaws.push({ axis: 'weft', line: b(9) % n, from: b(10) % (n - 4 + 1), len: 4, tone: 'slub' });
  }
  return { n, seed, digest: bytesToHex(d), weave, phase, warp, weft, over, bare, flaws, stray: input.strayLots !== 0n || input.verdict === 'wrong_rejection' };
}

// ---------------------------------------------------------------------------------------------
// drawing description (renderer-agnostic, deterministic)
// ---------------------------------------------------------------------------------------------
export const CELL = 6;

export interface SwatchDraw {
  size: number;
  paths: Array<{ cls: string; d: string }>;
  rects: Array<{ cls: string; x: number; y: number; w: number; h: number }>;
  stray: string | null;
}

export function drawSwatch(s: Swatch): SwatchDraw {
  const u = CELL;
  const buckets = new Map<string, string[]>();
  const add = (cls: string, d: string) => {
    const a = buckets.get(cls);
    if (a) a.push(d);
    else buckets.set(cls, [d]);
  };
  const rect = (x: number, y: number, w: number, h: number) => `M${x} ${y}h${w}v${h}h${-w}z`;
  for (let r = 0; r < s.n; r++) {
    for (let c = 0; c < s.n; c++) {
      const warpOver = s.bare || s.over[r * s.n + c];
      if (warpOver) {
        add(`sw-w${s.warp[c] ?? 0}${s.bare ? ' sw-bare' : ''}`, rect(c * u + 1, r * u, u - 2, u));
        add('sw-shade', rect(c * u + u - 2, r * u, 1, u));
      } else {
        add(`sw-f${s.weft[r] ?? 0}`, rect(c * u, r * u + 1, u, u - 2));
        add('sw-shade', rect(c * u, r * u + u - 2, u, 1));
      }
    }
  }
  const order = [...buckets.keys()].sort();
  const paths = order.map((cls) => ({ cls, d: (buckets.get(cls) ?? []).join('') }));
  const rects = s.flaws.map((f) =>
    f.axis === 'warp'
      ? { cls: `sw-${f.tone}`, x: f.line * u + 1, y: f.from * u, w: u - 2, h: f.len * u }
      : { cls: `sw-${f.tone}`, x: f.from * u, y: f.line * u + 1, w: f.len * u, h: u - 2 },
  );
  const stray = s.stray ? `M${u / 2} ${s.n * u - u / 2}L${s.n * u - u / 2} ${u / 2}` : null;
  return { size: s.n * u, paths, rects, stray };
}

/** Plain-language description for assistive tech. */
export function describeSwatch(s: Swatch, verdictLabel: string): string {
  const bits = [`Cloth swatch, ${s.weave} weave, derived from SHA-256 ${s.digest.slice(0, 8)}`];
  if (s.bare) bits.push('bare warp: nothing was woven');
  const snags = s.flaws.filter((f) => f.tone === 'snag').length;
  const slubs = s.flaws.filter((f) => f.tone === 'slub').length;
  if (snags) bits.push(`${snags} red snag${snags > 1 ? 's' : ''}: leaked exposure`);
  if (slubs) bits.push('weld slub: unauthorised change');
  if (s.stray) bits.push('stray thread: position in another market');
  if (!snags && !slubs && !s.stray && !s.bare) bits.push('even weave: no flaw');
  return `${bits.join('; ')}. Verdict: ${verdictLabel}.`;
}
