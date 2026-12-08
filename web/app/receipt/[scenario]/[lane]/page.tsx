import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ReceiptView } from '@/components/ReceiptView';
import { getEvidence } from '@/lib/evidence-server';

export const dynamicParams = false;

export function generateStaticParams() {
  return getEvidence().scenarios.flatMap((sc) => [...sc.results, ...sc.variants].map((r) => ({ scenario: sc.id, lane: r.lane })));
}

export async function generateMetadata({ params }: { params: Promise<{ scenario: string; lane: string }> }): Promise<Metadata> {
  const { scenario, lane } = await params;
  const sc = getEvidence().scenarios.find((s) => s.id === scenario);
  return { title: sc ? `${sc.title} · lane ${lane}` : 'Receipt' };
}

export default async function ReceiptPage({ params }: { params: Promise<{ scenario: string; lane: string }> }) {
  const { scenario, lane } = await params;
  const e = getEvidence();
  const sc = e.scenarios.find((s) => s.id === scenario);
  const r = sc ? [...sc.results, ...sc.variants].find((x) => x.lane === lane) : undefined;
  if (!sc || !r) notFound();
  return (
    <div className="shell page-narrow">
      <ReceiptView evidence={e} scenario={sc} result={r} heading="h1" />
    </div>
  );
}
