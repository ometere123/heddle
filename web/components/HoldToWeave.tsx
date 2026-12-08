'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

/**
 * Hold-to-weave: press and hold (pointer, touch, or hold Space/Enter) until both legs are drawn through.
 * Release early and everything springs back: "Nothing moved." Never a hold-only control: a visible
 * Arm -> Confirm path does the same for keyboard and assistive-technology users.
 */
export interface HoldToWeaveProps {
  onComplete: () => void;
  /** Called every frame while holding (0..1) and with 0 on release; drive CSS variables, not React state. */
  onProgress?: (p: number, phase: 'holding' | 'released' | 'done') => void;
  disabled?: boolean;
  holdMs?: number;
  label?: string;
  hint?: string;
  /** Rendered beside the "Arm instead" control (e.g. a Back button). */
  extra?: ReactNode;
}

const KEYS = new Set([' ', 'Enter']);
const vibrate = (p: number | number[]) => {
  try {
    navigator.vibrate?.(p);
  } catch {
    /* unsupported */
  }
};

export function HoldToWeave({ onComplete, onProgress, disabled = false, holdMs = 900, label = 'Hold to weave both legs', hint, extra }: HoldToWeaveProps) {
  const [phase, setPhase] = useState<'idle' | 'holding' | 'done'>('idle');
  const [armed, setArmed] = useState(false);
  const [live, setLive] = useState('');
  const [quarter, setQuarter] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);
  const confirmBtn = useRef<HTMLButtonElement>(null);
  const raf = useRef(0);
  const t0 = useRef(0);
  const holding = useRef(false);
  const done = useRef(false);
  const propsRef = useRef({ onComplete, onProgress });
  useEffect(() => {
    propsRef.current = { onComplete, onProgress };
  });

  const setP = useCallback((p: number, ph: 'holding' | 'released' | 'done') => {
    btn.current?.style.setProperty('--hold', String(p));
    propsRef.current.onProgress?.(p, ph);
  }, []);

  const finish = useCallback(() => {
    cancelAnimationFrame(raf.current);
    holding.current = false;
    done.current = true;
    setPhase('done');
    setArmed(false);
    setP(1, 'done');
    vibrate([14, 40, 14]);
    setLive('Woven. Both legs moved together.');
    propsRef.current.onComplete();
  }, [setP]);

  const start = useCallback(() => {
    if (disabled || done.current || holding.current) return;
    holding.current = true;
    t0.current = performance.now();
    setPhase('holding');
    setQuarter(0);
    vibrate(10);
    setLive('Holding. Keep holding to draw both legs through together. Let go to cancel.');
    const tick = (now: number) => {
      if (!holding.current) return;
      const p = Math.min(1, (now - t0.current) / holdMs);
      setP(p, 'holding');
      setQuarter(Math.floor(p * 4));
      if (p >= 1) finish();
      else raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }, [disabled, finish, holdMs, setP]);

  const release = useCallback(() => {
    if (!holding.current) return;
    cancelAnimationFrame(raf.current);
    holding.current = false;
    setPhase('idle');
    setQuarter(0);
    setP(0, 'released');
    setLive('Released early. Nothing moved.');
  }, [setP]);

  useEffect(() => {
    const stop = () => release();
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', stop);
    return () => {
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', stop);
      cancelAnimationFrame(raf.current);
    };
  }, [release]);

  useEffect(() => {
    if (armed) confirmBtn.current?.focus();
  }, [armed]);

  const label2 = phase === 'done' ? 'Woven' : phase === 'holding' ? 'Keep holding…' : label;
  return (
    <div className="hold-wrap">
      <button
        ref={btn}
        type="button"
        className="hold"
        data-phase={phase}
        data-quarter={quarter}
        disabled={disabled || phase === 'done'}
        aria-describedby="hold-help"
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          start();
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (KEYS.has(e.key)) {
            e.preventDefault();
            if (!e.repeat) start();
          }
        }}
        onKeyUp={(e) => {
          if (KEYS.has(e.key)) {
            e.preventDefault();
            release();
          }
        }}
        onClick={(e) => {
          // A click with no pointer or key sequence behind it is an assistive-technology activation: arm, never fire.
          if (e.detail === 0 && !done.current && !holding.current) {
            setArmed(true);
            setLive('Armed. Choose Confirm to weave both legs, or Cancel.');
          }
        }}
      >
        <span className="hold__tracks" aria-hidden="true">
          <span className="hold__track hold__track--spot" />
          <span className="hold__track hold__track--perp" />
        </span>
        <span className="hold__label">
          <Icon name="knot" />
          <span>{label2}</span>
        </span>
        <span className="hold__steps" aria-hidden="true">{phase === 'holding' ? `${quarter * 25}%` : ''}</span>
      </button>
      <p id="hold-help" className="hold__help" data-live={live ? 'true' : 'false'}>
        {live || hint || 'Press and hold for about one second. Let go early and nothing moves.'}
      </p>
      {phase !== 'done' ? (
        armed ? (
          <div className="hold__arm" role="group" aria-label="Confirm without holding">
            <button ref={confirmBtn} type="button" className="btn btn--spot" onClick={finish} disabled={disabled}>
              <Icon name="check" /> Confirm and weave
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                setArmed(false);
                setLive('Cancelled. Nothing moved.');
                btn.current?.focus();
              }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <div className="hold__row">
            <button
              type="button"
              className="btn btn--quiet btn--sm hold__alt"
              disabled={disabled}
              onClick={() => {
                setArmed(true);
                setLive('Armed. Choose Confirm to weave both legs, or Cancel.');
              }}
            >
              Can’t hold? Arm instead
            </button>
            {extra}
          </div>
        )
      ) : null}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{live}</div>
    </div>
  );
}
