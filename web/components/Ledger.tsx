import type { ReactNode } from 'react';
import { NumTag, type TagKind } from './Chips';

/** One row of a ledger: label, value, and an optional number tag with a note. */
export function Fig({ label, note, tag, children, meta }: { label: ReactNode; note?: ReactNode; tag?: TagKind; children: ReactNode; meta?: ReactNode }) {
  return (
    <div className="ledger__row">
      <dt>
        {label}
        {note ? <span className="ledger__note">{note}</span> : null}
      </dt>
      <dd>{children}</dd>
      {tag || meta ? (
        <div className="ledger__meta">
          {tag ? <NumTag kind={tag} /> : null}
          {meta}
        </div>
      ) : null}
    </div>
  );
}
