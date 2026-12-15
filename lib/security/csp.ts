/**
 * Content Security Policy (Milestone 6 Stage 1). Scripts must carry the per-request nonce
 * ('strict-dynamic' lets those scripts load the application's own chunks). Sent report-only
 * first (docs/security/security-model.md §CSP); enforcement is a later, separate decision.
 */
export const CSP_REPORT_ONLY_HEADER = 'content-security-policy-report-only';
export const CSP_REPORT_PATH = '/api/csp-report';

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function cspHeader(nonce: string, development = false): string {
  const supabase = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const connect = ["'self'", supabase].filter(Boolean).join(' ');
  return [
    "default-src 'self'",
    // 'unsafe-eval' only for the development server (React debugging); never in production.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    // Next.js and React set inline style attributes; styles cannot run code.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect}`,
    "frame-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
    'report-to csp',
  ].join('; ');
}

export const reportingEndpoints = () => `csp="${CSP_REPORT_PATH}"`;
