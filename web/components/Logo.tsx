/** The mark: a heddle bar with two threads (spot, perp) lifted together. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect x="3" y="6" width="26" height="4.5" rx="2.25" fill="currentColor" />
      <path d="M10 10.5v13.5" stroke="var(--spot)" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M22 10.5v10" stroke="var(--perp)" strokeWidth="3.4" strokeLinecap="round" />
      <circle cx="10" cy="26.2" r="1.7" fill="var(--spot)" />
      <circle cx="22" cy="22.6" r="1.7" fill="var(--perp)" />
    </svg>
  );
}
