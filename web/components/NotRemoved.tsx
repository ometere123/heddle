import { Icon } from './Icon';

const RISKS: Array<[string, string]> = [
  ['Market risk', 'If SOL moves, the value of what you still hold moves with it. Reducing a hedge changes what you are exposed to; it does not make prices behave.'],
  ['Funding risk', 'Perp positions pay or receive funding while they are open. Heddle does not change the rate you pay or earn.'],
  ['Basis risk', 'The perp price and the spot price can drift apart. A hedge that is the same size is not a perfect hedge.'],
  ['Liquidation risk', 'Margin on the perp account is yours to manage. Heddle does not top it up and cannot stop a liquidation.'],
  ['Oracle risk', 'Venues price margin and marks from oracles. A wrong or stale oracle is outside what Heddle checks.'],
  ['Smart-contract risk', 'Phoenix, Jupiter, the AMMs and Heddle’s own guard are programs. They can have bugs. Heddle’s guard has not been audited.'],
];

/** Permanent, plain statement of what Heddle does not fix. Shown on every receipt and next to every claim. */
export function NotRemoved({ compact = false }: { compact?: boolean }) {
  return (
    <section className="card card--well not-removed" aria-labelledby="not-removed-h">
      <h2 id="not-removed-h" className="not-removed__h">
        <Icon name="warn" /> What Heddle does not remove
      </h2>
      <p>
        Heddle fixes <strong>execution leg risk</strong>: a swap that succeeds while its hedge does not. That is all. A failed transaction can still cost the network fee.
      </p>
      <ul className={`list-plain not-removed__list${compact ? ' not-removed__list--compact' : ''}`}>
        {RISKS.map(([t, d]) => (
          <li key={t}>
            <strong>{t}.</strong> {d}
          </li>
        ))}
      </ul>
    </section>
  );
}
