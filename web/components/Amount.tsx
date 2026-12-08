'use client';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { fmtLamportsAsSol, fmtSol, fmtUsdc, solExact, usdcExact } from '@/lib/format';
import { Icon } from './Icon';

/** USDC with 2 decimals and SOL with 4 by default; one switch reveals the exact atoms behind every number in scope. */
const ExactCtx = createContext<{ exact: boolean; toggle: () => void }>({ exact: false, toggle: () => undefined });

export function ExactProvider({ children }: { children: ReactNode }) {
  const [exact, setExact] = useState(false);
  return <ExactCtx.Provider value={{ exact, toggle: () => setExact((v) => !v) }}>{children}</ExactCtx.Provider>;
}

export function ExactSwitch() {
  const { exact, toggle } = useContext(ExactCtx);
  return (
    <button type="button" className="btn btn--quiet btn--sm exact-switch" aria-pressed={exact} onClick={toggle}>
      <Icon name="eye" /> {exact ? 'Rounded amounts' : 'Exact amounts'}
    </button>
  );
}

export function Usdc({ atoms, sign = false }: { atoms: bigint; sign?: boolean }) {
  const { exact } = useContext(ExactCtx);
  return <span className="num">{exact ? `${sign && atoms > 0n ? '+' : ''}${usdcExact(atoms)}` : fmtUsdc(atoms, { sign })}</span>;
}

export function Sol({ atoms, sign = false }: { atoms: bigint; sign?: boolean }) {
  const { exact } = useContext(ExactCtx);
  return <span className="num">{exact ? `${sign && atoms > 0n ? '+' : ''}${solExact(atoms)}` : fmtSol(atoms, { sign })}</span>;
}

export function Lamports({ lamports }: { lamports: bigint }) {
  const { exact } = useContext(ExactCtx);
  return <span className="num">{exact ? `${lamports.toString()} lamports` : `${fmtLamportsAsSol(lamports)} SOL`}</span>;
}
