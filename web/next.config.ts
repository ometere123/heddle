import type { NextConfig } from 'next';

/**
 * Heddle web. Static-first: the proof pages are prerendered from the evidence bundle at build
 * time; only /api/* run on the server (read-only mainnet data, no signing, no secrets in bundles).
 */
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Hosted sandbox: native LiteSVM addon stays external; recorded world + pinned program binaries are traced into the functions.
  serverExternalPackages: ['litesvm'],
  outputFileTracingIncludes: { '/api/sandbox/*': ['./sandbox-data/**/*'] },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      {
        // Evidence files are immutable per deployment but small: let caches revalidate cheaply.
        source: '/evidence/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=300, must-revalidate' }],
      },
    ];
  },
};

export default nextConfig;
