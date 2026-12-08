import type { Metadata } from 'next';
import { Journey } from '@/components/Journey';
import { ONE_ACTION } from '@/lib/copy';
import { ProvChip } from '@/components/Chips';
import { getEvidence } from '@/lib/evidence-server';

export const metadata: Metadata = { title: 'Reduce a hedge' };

export default function UnwindPage() {
  const e = getEvidence();
  // The ordinary flow only ever needs the valid, authorised requests: send nothing adversarial to this page.
  const slim = { ...e, scenarios: e.scenarios.filter((s) => s.group === 'valid') };
  return (
    <div className="shell">
      <header className="page-head page-head--split">
        <div>
          <p className="eyebrow">Reduce a hedge</p>
          <h1 className="h1-page">Reduce the matched part of your hedge.</h1>
        </div>
        <div>
          <p className="lede lede--tight only-wide">{ONE_ACTION}</p>
          <div className="chip-row">
            <ProvChip kind="sandbox" />
            <ProvChip kind="recorded" />
          </div>
        </div>
      </header>
      <Journey evidence={slim} />
    </div>
  );
}
