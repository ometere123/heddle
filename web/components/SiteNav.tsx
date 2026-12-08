'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const LINKS = [
  { href: '/unwind', label: 'Unwind' },
  { href: '/proof', label: 'Proof' },
  { href: '/how', label: 'How' },
  { href: '/live', label: 'Live' },
] as const;

export function SiteNav() {
  const path = usePathname() ?? '';
  return (
    <nav className="nav" aria-label="Primary">
      {LINKS.map((l) => (
        <Link key={l.href} href={l.href} aria-current={path === l.href || path.startsWith(`${l.href}/`) ? 'page' : undefined}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
