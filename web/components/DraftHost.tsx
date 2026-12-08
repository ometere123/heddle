'use client';
import { useCallback, useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import type { Evidence } from '@/lib/evidence';
import { ReceiptView } from './ReceiptView';
import { Sheet } from './Sheet';

interface Sel {
  scenario: string;
  lane: string;
}
const HASH = /^#r=([a-z0-9][a-z0-9_-]{0,63})\/([A-Z][A-Za-z0-9-]{0,15})$/;

function Loaded({ sel }: { sel: Sel }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; evidence: Evidence }>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    void import('@/lib/evidence-client')
      .then((m) => m.loadEvidenceClient())
      .then((evidence) => live && setState({ status: 'ready', evidence }))
      .catch((err: unknown) => live && setState({ status: 'error', message: err instanceof Error ? err.message : String(err) }));
    return () => {
      live = false;
    };
  }, []);
  if (state.status === 'loading') return <p role="status" className="muted">Loading the recorded result…</p>;
  if (state.status === 'error')
    return (
      <p className="callout callout--bad" role="alert">
        Could not load the evidence file ({state.message}). <a href={`/receipt/${sel.scenario}/${sel.lane}`}>Open this result as its own page.</a>
      </p>
    );
  const sc = state.evidence.scenarios.find((s) => s.id === sel.scenario);
  const r = sc ? [...sc.results, ...sc.variants].find((x) => x.lane === sel.lane) : undefined;
  if (!sc || !r) return <p className="callout callout--warn" role="alert">There is no recorded result for {sel.scenario} / {sel.lane}.</p>;
  return <ReceiptView evidence={state.evidence} scenario={sc} result={r} heading="h3" />;
}

/** Wraps the server-rendered matrix: a click on a cell opens its receipt in a sheet; without script, cells are plain links. */
export function DraftHost({ children }: { children: ReactNode }) {
  const [sel, setSel] = useState<Sel | null>(null);

  useEffect(() => {
    const read = () => {
      const m = HASH.exec(window.location.hash);
      setSel(m ? { scenario: m[1] ?? '', lane: m[2] ?? '' } : null);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  const onClick = useCallback((ev: MouseEvent<HTMLDivElement>) => {
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
    const a = (ev.target as HTMLElement).closest<HTMLAnchorElement>('a[data-cell]');
    if (!a) return;
    ev.preventDefault();
    const s = { scenario: a.dataset.scenario ?? '', lane: a.dataset.lane ?? '' };
    window.history.pushState(null, '', `#r=${s.scenario}/${s.lane}`);
    setSel(s);
  }, []);

  const close = useCallback(() => {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    setSel(null);
  }, []);

  return (
    <div onClick={onClick}>
      {children}
      <Sheet open={sel !== null} onClose={close} title="Recorded result" id="result-sheet">
        {sel ? <Loaded key={`${sel.scenario}/${sel.lane}`} sel={sel} /> : null}
      </Sheet>
    </div>
  );
}
