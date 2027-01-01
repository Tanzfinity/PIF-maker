import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { AUTH_COOKIE_OPTIONS } from '@/lib/database/cookie-options';
import { cspHeader, CSP_REPORT_ONLY_HEADER, newNonce, reportingEndpoints } from '@/lib/security/csp';

/**
 * Runs before every page request.
 * 1. Content Security Policy (Milestone 6 Stage 1): a fresh nonce per request, sent as
 *    Content-Security-Policy-Report-Only while violations are collected. Next.js reads the nonce
 *    from the request header and adds it to its own scripts. The enforced baseline policy
 *    (frame-ancestors, base-uri, form-action, object-src) stays in next.config.ts.
 * 2. Refreshes the Supabase session cookie on authenticated areas. Authorisation is NOT decided
 *    here: every page, action and route checks the user itself (lib/auth/session.ts).
 */
const SESSION_PATHS = ['/dashboard', '/sign-in', '/register', '/forgot-password', '/reset-password', '/auth/'];

export async function proxy(request: NextRequest) {
  const nonce = newNonce();
  const policy = cspHeader(nonce, process.env.NODE_ENV === 'development');
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(CSP_REPORT_ONLY_HEADER, policy);
  requestHeaders.set('x-nonce', nonce);

  const next = () => NextResponse.next({ request: { headers: requestHeaders } });
  let response = next();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const path = request.nextUrl.pathname;
  if (url && key && SESSION_PATHS.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`))) {
    const supabase = createServerClient(url, key, {
      cookieOptions: AUTH_COOKIE_OPTIONS,
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet, headers) => {
          toSet.forEach(({ name, value }) => request.cookies.set(name, value));
          // Keep the CSP request headers, and carry the refreshed cookies to the page.
          requestHeaders.set('cookie', request.headers.get('cookie') ?? '');
          response = next();
          toSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
          Object.entries(headers ?? {}).forEach(([k, v]) => response.headers.set(k, v));
        },
      },
    });
    const { data } = await supabase.auth.getUser();
    // A signed-out visitor with an invitation link gets an explanation on the sign-in page. The token is not passed on.
    if (!data.user && path === '/dashboard/invitations/accept') {
      response = NextResponse.redirect(new URL('/sign-in?notice=invitation', request.url));
    }
  }

  response.headers.set(CSP_REPORT_ONLY_HEADER, policy);
  response.headers.set('Reporting-Endpoints', reportingEndpoints());
  return response;
}

export const config = {
  matcher: [
    // Every page; not API routes (JSON, own headers) or static build assets.
    '/((?!api/|_next/static|_next/image|favicon.ico).*)',
  ],
};
