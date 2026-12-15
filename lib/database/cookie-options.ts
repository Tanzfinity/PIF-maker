/**
 * Session cookie flags (Milestone 6 Stage 1). The auth cookies are not readable by page scripts
 * (HttpOnly), are sent only over HTTPS outside local development (Secure), and are not sent on
 * cross-site sub-requests or form posts (SameSite=Lax). No browser code reads the session: every
 * Supabase call that needs it runs on the server.
 */
export const AUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV !== 'development',
  sameSite: 'lax' as const,
  path: '/',
};
