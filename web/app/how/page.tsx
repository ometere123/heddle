import type { Metadata } from 'next';
import Link from 'next/link';
import { NotRemoved } from '@/components/NotRemoved';
import { NumTag } from '@/components/Chips';
import { getEvidence } from '@/lib/evidence-server';
import { fmtSol } from '@/lib/format';
import { RECEIPT_LEN, PRE_RECORD_LEN } from '@/lib/receipt';

export const metadata: Metadata = { title: 'How it works' };

const LAYOUT: Array<[string, string]> = [
  ['0–8', 'magic “HDDLRCPT”'], ['8–12', 'version, status, spot mode, pad'], ['12–16', 'asset id (u32)'], ['16–32', 'nonce, slot (u64 each)'],
  ['32–48', 'spot before, spot after (u64)'], ['48–64', 'perp lots before, after (i64)'], ['64–80', 'wallet USDC before, after (u64)'],
  ['80–104', 'spot sold, perp lots reduced, atoms per lot (u64)'], ['104–136', 'net exposure before, after (i128)'],
  ['136–168', 'equity after, collateral after, quote basis after, funding after (i64)'], ['168–192', 'equity ceiling, equity floor (i64), minimum USDC out (u64)'],
];

export default function HowPage() {
  const e = getEvidence();
  const k = e.setup.atoms_per_lot;
  return (
    <div className="shell page-narrow">
      <header className="page-head">
        <p className="eyebrow">How it works</p>
        <h1 className="h1-page">One transaction, two legs, one verdict.</h1>
        <p className="lede lede--tight">Heddle does not trade for you. It wraps a hedge unwind in two guard instructions that read the real account state before and after, and revert everything unless the result is exactly what you approved.</p>
      </header>

      <section className="proof-sec" aria-labelledby="anat-h">
        <h2 id="anat-h">The shape of the transaction</h2>
        <ol className="steps">
          <li><strong>Compute budget</strong> (optional).</li>
          <li><strong>Pre</strong>: checks every account, the allow-list, that your state still equals what you reviewed, and records the “before” (<code>HDDLPRE1</code>, {PRE_RECORD_LEN} bytes).</li>
          <li><strong>One Jupiter route</strong> selling exactly the approved SOL into your own USDC account.</li>
          <li><strong>One Phoenix reduce-only IOC order</strong> for exactly the approved lots, priced no worse than your bound.</li>
          <li><strong>Post</strong> (always last): recomputes positions, proceeds and cost, then writes the receipt (<code>HDDLRCPT</code>, {RECEIPT_LEN} bytes).</li>
        </ol>
        <p className="muted">Anything else in the transaction, a second swap, a transfer, a missing Post, is refused. These attacks are executed in the <Link href="/proof">proof</Link>.</p>
      </section>

      <section className="proof-sec" aria-labelledby="inv-h">
        <h2 id="inv-h">The invariant</h2>
        <p>With spot S, signed perp position P (lots × {fmtSol(k)} SOL) and exposure E = S + P, reducing by q must give S′ = S − q, P′ = P + q and E′ = E. Each leg is checked on its own and E is checked in aggregate. All arithmetic is integers.</p>
        <p><NumTag kind="enforced" /> Example from the recorded run: spot 10.0000 → 6.0000 SOL, short −750 → −350 lots, net exposure +2.5000 SOL before and after.</p>
      </section>

      <section className="proof-sec" aria-labelledby="cost-h">
        <h2 id="cost-h">What “cost” means</h2>
        <p>Cost is the fall in your USDC-denominated equity A = wallet USDC + Phoenix collateral + quote basis + unsettled funding, measured by Pre and again by Post. It includes the swap spread and the perp’s fee and slippage. The network fee is paid in SOL and is reported separately. Phoenix collateral is not spendable USDC, which is why receipts show them apart.</p>
        <p className="muted">Funding that accrues between your review and landing also moves A. The proof shows two honest false refusals caused by exactly that.</p>
      </section>

      <section className="proof-sec" aria-labelledby="chk-h">
        <h2 id="chk-h">The {e.constraint_catalog.length} checks, in order</h2>
        <ol className="guard-list">{e.constraint_catalog.map((c) => <li key={c.id}><code>{c.id}</code>: {c.label}</li>)}</ol>
      </section>

      <section className="proof-sec" aria-labelledby="rc-h">
        <h2 id="rc-h">The receipt</h2>
        <details className="disclose">
          <summary>{RECEIPT_LEN}-byte layout (little-endian)</summary>
          <div className="disclose__body"><dl className="kv">{LAYOUT.map(([o, d]) => <div key={o}><dt>bytes {o}</dt><dd>{d}</dd></div>)}</dl></div>
        </details>
        <p className="muted">Any browser can decode it and recompute the cost from the Pre record and the receipt: use “Check my work” on any result.</p>
      </section>

      <section className="proof-sec" aria-labelledby="why-h">
        <h2 id="why-h">Why Solana</h2>
        <p>A transaction is atomic and can carry the guard’s Pre and Post around calls to Jupiter and Phoenix. Post can read the Phoenix position through a CPI and the instructions sysvar, so the verdict comes from real account state, not from what an app says it intended.</p>
      </section>

      <section className="proof-sec" aria-labelledby="lim-h">
        <h2 id="lim-h">What this is not</h2>
        <p>The guard has not been audited. It was built and tested for this hackathon in a local VM against real program binaries; nothing was sent to mainnet. Heddle fixes execution leg risk only.</p>
        <NotRemoved />
      </section>

      <section className="proof-sec" aria-labelledby="cr-h">
        <h2 id="cr-h">Built during the hackathon, and what it stands on</h2>
        <p>All Heddle code was written during the Solana Perps and Prediction Markets hackathon. Open-source and third-party components, disclosed: Phoenix Rise SDK (MIT), LiteSVM (MIT/Apache-2.0), the deployed Jupiter v6, Orca Whirlpool and Phoenix program binaries (read-only from mainnet), @noble/hashes, zod, Next.js, React, and the Fraunces, Instrument Sans and JetBrains Mono fonts (SIL OFL via Fontsource).</p>
      </section>
    </div>
  );
}
