'use client';
import { useState } from 'react';
import { Icon } from './Icon';

export function CopyButton({ text, label = 'Copy', className = '' }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={`btn btn--quiet btn--sm ${className}`}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        });
      }}
    >
      <Icon name="copy" /> {done ? 'Copied' : label}
    </button>
  );
}
