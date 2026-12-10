import { resolve } from 'node:path';
import type { NextConfig } from 'next';

// The Content-Security-Policy is set per request with a nonce in src/proxy.ts
// (one policy only); the static security headers stay here.

// Container builds set NEXT_OUTPUT=standalone (apps/*/Dockerfile): a self-contained
// server with only the files it needs, traced from the monorepo root. Local
// `next start` (e2e) keeps the default output.
const standalone = process.env['NEXT_OUTPUT'] === 'standalone';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Optional path prefix (e.g. /ops) when the portal shares a host with the public site; set at build time.
  ...(process.env['NEXT_BASE_PATH'] ? { basePath: process.env['NEXT_BASE_PATH'] } : {}),
  ...(standalone ? { output: 'standalone' as const, outputFileTracingRoot: resolve(process.cwd(), '../..') } : {}),
  // Staff portal: never framed, never cached by intermediaries, no referrer leaks.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
    ];
  },
};

export default config;
