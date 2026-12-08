import type { Metadata } from 'next';
import { LiveView } from '@/components/LiveView';
import { getEvidence } from '@/lib/evidence-server';

export const metadata: Metadata = { title: 'Look at a wallet (read-only)' };

export default function LivePage() {
  const e = getEvidence();
  return (
    <div className="shell page-narrow">
      <header className="page-head">
        <p className="eyebrow">Live · read-only</p>
        <h1 className="h1-page">Look at a real wallet.</h1>
        <p className="lede lede--tight">See how Heddle would read a wallet’s spot SOL and Phoenix SOL-PERP position. Mainnet is read-only here: nothing can be signed or sent.</p>
      </header>
      <LiveView atomsPerLot={e.setup.atoms_per_lot} />
    </div>
  );
}
