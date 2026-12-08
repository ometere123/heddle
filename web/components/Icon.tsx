import type { SVGProps } from 'react';

const P = {
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  cross: <path d="M6 6l12 12M18 6L6 18" />,
  dash: <path d="M6 12h12" />,
  'arrow-right': <path d="M5 12h14M13 6l6 6-6 6" />,
  'arrow-left': <path d="M19 12H5M11 6l-6 6 6 6" />,
  'arrow-down': <path d="M12 5v14M6 13l6 6 6-6" />,
  lock: <path d="M7 11V8a5 5 0 0110 0v3M6 11h12v9H6z" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.01" />
    </>
  ),
  warn: <path d="M12 4l9 16H3zM12 10v4.5M12 17.2v.01" />,
  stop: <path d="M12 3l6.6 3.4v11.2L12 21l-6.6-3.4V6.4zM8.5 12h7" />,
  ban: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M5.6 5.6l12.8 12.8" />
    </>
  ),
  alert: <path d="M12 3l9 9-9 9-9-9zM12 8.5v4.5M12 15.8v.01" />,
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />,
  copy: <path d="M9 9h11v11H9zM5 15V4h11" />,
  cut: <path d="M6 7.5a2.5 2.5 0 100-.01M6 16.5a2.5 2.5 0 100-.01M8 8.5L20 18M8 15.5L20 6" />,
  retie: <path d="M4 12a8 8 0 018-8h3M15 1.5l3 2.5-3 2.5M20 12a8 8 0 01-8 8H9M9 22.5l-3-2.5 3-2.5" />,
  shield: <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5" />,
  eye: <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z" />,
  download: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  thread: <path d="M4 20c6 0 4-8 8-8s2-8 8-8" />,
  knot: <path d="M12 3v5M12 16v5M3 12h5M16 12h5M8.5 8.5l7 7M15.5 8.5l-7 7" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
} as const;

export type IconName = keyof typeof P;

export function Icon({ name, className, ...rest }: { name: IconName } & SVGProps<SVGSVGElement>) {
  return (
    <svg className={className ? `icon ${className}` : 'icon'} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      {P[name]}
    </svg>
  );
}
