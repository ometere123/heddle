import type { Metadata } from 'next';
import { SandboxApp } from '@/components/SandboxApp';

export const metadata: Metadata = { title: 'Sandbox' };

export default function SandboxPage() {
  return (
    <div className="shell page-narrow">
      <header className="page-head">
        <p className="eyebrow">Sandbox · simulated funds</p>
        <h1 className="h1-page">Run an unwind yourself.</h1>
        <p className="lede lede--tight">Pick a quantity and two limits, and watch the guard accept or refuse a fresh transaction. Everything runs in a local VM with the real programs; no real funds move.</p>
      </header>
      <SandboxApp />
    </div>
  );
}
