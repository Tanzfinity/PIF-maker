import type { NextConfig } from 'next';

// Baseline security headers (docs/security/security-model.md). The CSP is tightened further when
// Stripe and file uploads are added (Milestones 2 and 4).
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
];

// playwright-core reads this file when it is loaded, in a way the build cannot see (found on Vercel, D36).
const BROWSERS = './node_modules/playwright-core/browsers.json';
// The compressed browser for Vercel, read at run time (lib/pdf/browser.ts).
const CHROMIUM = './node_modules/@sparticuz/chromium/bin/**';

const nextConfig: NextConfig = {
  // No cacheComponents / partial prerendering: prerendered shells carry no CSP nonce (D49).
  // Every page renders per request (app/layout.tsx).
  poweredByHeader: false,
  // `next dev` would print Server Action arguments, which contain customer text (WP1).
  logging: { serverFunctions: false },
  // The PDF template embeds these fonts (lib/pdf/template.ts reads them at render time); the job
  // routes run the generation and export handlers.
  outputFileTracingIncludes: {
    '/api/jobs/run': ['./templates/pif/fonts/**', BROWSERS, CHROMIUM],
    '/api/cron/tick': ['./templates/pif/fonts/**', BROWSERS, CHROMIUM],
    '/dashboard/products/*/labels/*/pdf': ['./templates/pif/fonts/**', BROWSERS, CHROMIUM],
    '/api/pdf-test': ['./templates/pif/**', BROWSERS, CHROMIUM],
  },
  serverExternalPackages: ['@sparticuz/chromium'],
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // D81: keep every response out of search engines until public launch, including API responses
      // and files, which carry no robots meta tag. This is not access control.
      { source: '/:path*', headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] },
    ];
  },
};

export default nextConfig;
