/**
 * Lets the application's own background request pass Vercel's deployment protection on a PREVIEW
 * deployment (docs/operations/staging-background-work.md). It opens nothing by itself: the worker
 * route still checks its own signature, and every other request stays blocked by Vercel.
 *
 * The secret leaves the server only when all of this holds:
 *  - this is a preview deployment (never production, never local);
 *  - the target is one of this deployment's own addresses, as Vercel reports them, over HTTPS.
 * It is never logged and never put in an address. Vercel provides all four values by itself.
 */
import 'server-only';

export const BYPASS_HEADER = 'x-vercel-protection-bypass';

type Env = Record<string, string | undefined>;

export function protectionBypassHeaders(target: URL, env: Env = process.env): Record<string, string> {
  const secret = env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (env.VERCEL_ENV !== 'preview' || !secret || !/^[A-Za-z0-9_-]{16,256}$/.test(secret)) return {};
  // Compared as whole origins: another scheme, port or a similar host name is a different origin.
  const own = [env.VERCEL_URL, env.VERCEL_BRANCH_URL].filter(Boolean).map((host) => `https://${host}`);
  return own.includes(target.origin) ? { [BYPASS_HEADER]: secret } : {};
}
