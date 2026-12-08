'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from './Icon';

/** A bottom sheet on phones and a right-hand drawer on desktop, built on <dialog> (focus trap, Esc, inert page). */
export function Sheet({ open, onClose, title, children, id }: { open: boolean; onClose: () => void; title: string; children: ReactNode; id?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const last = useRef<Element | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      last.current = document.activeElement;
      d.showModal();
    } else if (!open && d.open) {
      d.close();
    }
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    const onCloseEv = () => {
      if (last.current instanceof HTMLElement) last.current.focus();
    };
    d.addEventListener('cancel', onCancel);
    d.addEventListener('close', onCloseEv);
    return () => {
      d.removeEventListener('cancel', onCancel);
      d.removeEventListener('close', onCloseEv);
    };
  }, [onClose]);
  return (
    <dialog
      ref={ref}
      id={id}
      className="sheet"
      aria-labelledby={`${id ?? 'sheet'}-title`}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="sheet__grab" aria-hidden="true" />
      <div className="sheet__bar">
        <h2 id={`${id ?? 'sheet'}-title`}>{title}</h2>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label={`Close: ${title}`}>
          <Icon name="close" /> Close
        </button>
      </div>
      <div className="sheet__body">{open ? children : null}</div>
    </dialog>
  );
}
