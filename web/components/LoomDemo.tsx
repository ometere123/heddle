'use client';
import { useState, type CSSProperties } from 'react';
import { ProvChip } from './Chips';
import { Icon } from './Icon';
import { Strands } from './Strands';

/**
 * Cut the heddle: the ten-second explanation of leg risk. A labelled ILLUSTRATION with its own round numbers
 * (a 4.00 SOL hedge). Quantities are integers in hundredths of a SOL; nothing here is a recorded result.
 */
const HEDGE = 400; // 4.00 SOL spot long, 4.00 SOL perp short
const PULL = 200; // the unwind pulls 2.00 SOL

const f2 = (n: number) => `${n < 0 ? '−' : ''}${Math.floor(Math.abs(n) / 100)}.${String(Math.abs(n) % 100).padStart(2, '0')}`;

export function LoomDemo() {
  const [cut, setCut] = useState(false);
  const [spotPulled, setSpotPulled] = useState(false);
  const [perpPulled, setPerpPulled] = useState(false);

  const spot = HEDGE - (spotPulled ? PULL : 0);
  const perp = -(HEDGE - (perpPulled ? PULL : 0));
  const net = spot + perp;
  const moved = spotPulled || perpPulled;
  const message =
    !moved ? 'The hedge is matched: 4.00 SOL spot against a 4.00 SOL short. Net exposure is zero.' :
    net === 0 ? 'Both legs moved together. Net exposure is still zero. Nothing leaked.' :
    net < 0 ? `Only the spot leg moved. You sold 2.00 SOL but the short stayed: you are now ${f2(-net)} SOL net short, unhedged.` :
    `Only the perp leg moved. The short shrank but the spot stayed: you are now ${f2(net)} SOL net long, unhedged.`;
  const leak = net !== 0;
  const css = { '--ws': spotPulled ? 1 : 0, '--wp': perpPulled ? 1 : 0 } as CSSProperties;

  const reset = () => {
    setSpotPulled(false);
    setPerpPulled(false);
  };

  return (
    <section className="demo card card--woven" aria-labelledby="demo-h">
      <div className="demo__top">
        <h2 id="demo-h" className="demo__h">Cut the heddle</h2>
        <ProvChip kind="illustration" />
      </div>
      <p className="muted small">A heddle lifts a set of threads together. Heddle does that to a spot leg and a perp leg. Cut the bar and pull one leg alone to see what leg risk is.</p>
      <div className="demo__loom">
        <Strands
          style={css}
          spot={{ from: HEDGE, to: HEDGE - PULL }}
          perp={{ from: HEDGE, to: HEDGE - PULL }}
          max={HEDGE}
          cut={cut}
          className={leak ? 'strands--leak' : ''}
          label={`Spot ${f2(spot)} SOL and perp ${f2(perp)} SOL hang from ${cut ? 'two separate bars' : 'one bar'}. Net exposure ${f2(net)} SOL.`}
        />
      </div>
      <dl className={`meter${leak ? ' meter--leak' : ''}`}>
        <div><dt>Spot</dt><dd className="num">{f2(spot)}</dd></div>
        <div><dt>Perp</dt><dd className="num">{f2(perp)}</dd></div>
        <div><dt>Net exposure</dt><dd className="num meter__net">{net === 0 ? '0.00' : f2(net)}</dd></div>
      </dl>
      <p className="demo__msg" role="status" aria-live="polite">{message}</p>
      <div className="demo__controls">
        <button type="button" className={`btn ${cut ? 'btn--danger' : 'btn--ghost'}`} aria-pressed={cut} onClick={() => { setCut((c) => !c); reset(); }}>
          <Icon name={cut ? 'retie' : 'cut'} /> {cut ? 'Retie the heddle' : 'Cut the heddle'}
        </button>
        {cut ? (
          <>
            <button type="button" className="btn btn--spot" disabled={spotPulled} onClick={() => setSpotPulled(true)}>Pull the spot bar alone</button>
            <button type="button" className="btn btn--ghost" disabled={perpPulled} onClick={() => setPerpPulled(true)}>Pull the perp bar alone</button>
          </>
        ) : (
          <button type="button" className="btn btn--spot" disabled={spotPulled && perpPulled} onClick={() => { setSpotPulled(true); setPerpPulled(true); }}>
            Weave 2.00 SOL
          </button>
        )}
        {moved ? (
          <button type="button" className="btn btn--quiet" onClick={reset}>Start again</button>
        ) : null}
      </div>
    </section>
  );
}
