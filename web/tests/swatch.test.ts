import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { drawSwatch, describeSwatch, generateSwatch, swatchMaterial, swatchSeed, type SwatchInput } from '../lib/swatch.ts';

const base: SwatchInput = { material: 'ab'.repeat(68), scenarioId: 'valid-reduce-1', lane: 'C', verdict: 'correct_commit', outcome: 'committed', leakAtoms: 0n, scaleAtoms: 1_000_000_000n, strayLots: 0n };

describe('swatch', () => {
  it('is deterministic: same input, same cloth', () => {
    const a = generateSwatch(base);
    const b = generateSwatch({ ...base });
    expect(a).toEqual(b);
    expect(drawSwatch(a)).toEqual(drawSwatch(b));
  });

  it('digest is SHA-256 of the documented seed (re-derivable anywhere)', () => {
    const s = generateSwatch(base);
    const seed = `HDDL-SWATCH/1|${base.material}|valid-reduce-1|C`;
    expect(swatchSeed(base)).toBe(seed);
    expect(s.digest).toBe(createHash('sha256').update(seed).digest('hex'));
  });

  it('identity changes with any ingredient of the seed', () => {
    const d = (o: Partial<SwatchInput>) => generateSwatch({ ...base, ...o }).digest;
    const ref = d({});
    expect(d({ lane: 'B' })).not.toBe(ref);
    expect(d({ scenarioId: 'valid-close' })).not.toBe(ref);
    expect(d({ material: 'cd'.repeat(68) })).not.toBe(ref);
  });

  it('an even weave has no flaws', () => {
    const s = generateSwatch(base);
    expect(s.flaws).toHaveLength(0);
    expect(s.bare).toBe(false);
    expect(s.stray).toBe(false);
    expect(drawSwatch(s).rects).toHaveLength(0);
  });

  it('a leak is visible: red snags along the leg that moved alone', () => {
    const short = generateSwatch({ ...base, verdict: 'exposure_leak', leakAtoms: -1_000_000_000n });
    expect(short.flaws.length).toBeGreaterThan(0);
    expect(short.flaws.every((f) => f.tone === 'snag' && f.axis === 'warp')).toBe(true);
    const long = generateSwatch({ ...base, verdict: 'exposure_leak', leakAtoms: 400_000_000n });
    expect(long.flaws.every((f) => f.axis === 'weft')).toBe(true);
    expect(drawSwatch(short).rects.length).toBe(short.flaws.length);
  });

  it('a bigger leak is a bigger flaw', () => {
    const small = generateSwatch({ ...base, verdict: 'exposure_leak', leakAtoms: -50_000_000n });
    const big = generateSwatch({ ...base, verdict: 'exposure_leak', leakAtoms: -1_000_000_000n });
    expect(big.flaws.length).toBeGreaterThanOrEqual(small.flaws.length);
    expect(big.flaws[0]!.len).toBeGreaterThanOrEqual(small.flaws[0]!.len);
  });

  it('an unauthorised change is a slub; stray markets add a stray thread; a revert is bare warp', () => {
    expect(generateSwatch({ ...base, verdict: 'unauthorized_change' }).flaws.map((f) => f.tone)).toEqual(['slub', 'slub']);
    expect(generateSwatch({ ...base, strayLots: 3n }).stray).toBe(true);
    const bare = generateSwatch({ ...base, verdict: 'correct_rejection', outcome: 'reverted' });
    expect(bare.bare).toBe(true);
    expect(drawSwatch(bare).paths.some((p) => p.cls.includes('sw-bare'))).toBe(true);
  });

  it('flaws stay inside the 12x12 cloth', () => {
    for (let i = 0; i < 40; i++) {
      const s = generateSwatch({ ...base, material: i.toString(16).padStart(2, '0').repeat(68), verdict: 'exposure_leak', leakAtoms: -BigInt(1 + i) * 40_000_000n });
      for (const f of s.flaws) {
        expect(f.line).toBeGreaterThanOrEqual(0);
        expect(f.line).toBeLessThan(s.n);
        expect(f.from).toBeGreaterThanOrEqual(0);
        expect(f.from + f.len).toBeLessThanOrEqual(s.n);
      }
    }
  });

  it('material falls back to log hashes when there is no receipt', () => {
    expect(swatchMaterial('aa', ['h1'])).toBe('aa');
    expect(swatchMaterial(null, ['h1', 'h2'])).toBe('nr:h1,h2');
  });

  it('has a plain-language description for assistive tech', () => {
    const t = describeSwatch(generateSwatch({ ...base, verdict: 'exposure_leak', leakAtoms: -1_000_000_000n }), 'Exposure leaked');
    expect(t).toMatch(/red snag/);
    expect(t).toMatch(/Exposure leaked/);
    expect(describeSwatch(generateSwatch(base), 'Completed')).toMatch(/even weave/);
  });
});
