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
  ...(standalone ? { output: 'standalone' as const, outputFileTracingRoot: resolve(process.cwd(), '../..') } : {}),
  // Shared message catalogue (TypeScript source in the workspace).
  transpilePackages: ['@chema/shared'],
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      // PWA: the worker must always be revalidated so a fix reaches every phone.
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache' }, { key: 'Service-Worker-Allowed', value: '/' }] },
      // Secure hand-off links carry a token in the fragment; never cache or leak the page.
      { source: '/h', headers: [{ key: 'Cache-Control', value: 'no-store' }, { key: 'Referrer-Policy', value: 'no-referrer' }] },
    ];
  },
};

export default config;
