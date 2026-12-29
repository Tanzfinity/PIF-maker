/**
 * Immediate dispatch: after enqueuing, the server pings the worker route so work starts within
 * seconds. If the ping fails, the cron backstop picks the job up later; nothing is lost.
 */
import 'server-only';
import { serverEnv } from '@/lib/config';
import { protectionBypassHeaders } from './protection-bypass';
import { sign, SIGNATURE_HEADER, TIMESTAMP_HEADER } from './signing';

export async function dispatchWorker(): Promise<boolean> {
  const env = serverEnv();
  const body = JSON.stringify({ reason: 'enqueue' });
  const ts = Math.floor(Date.now() / 1000);
  // The destination comes from the server's configuration only; callers cannot choose it.
  const url = new URL('/api/jobs/run', env.APP_URL);
  const bypass = protectionBypassHeaders(url);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [SIGNATURE_HEADER]: sign(env.JOBS_SIGNING_SECRET, ts, body),
        [TIMESTAMP_HEADER]: String(ts),
        ...bypass,
      },
      body,
      // A redirect would carry the bypass header to another address: never follow one with it.
      ...(Object.keys(bypass).length ? { redirect: 'manual' as const } : {}),
      signal: AbortSignal.timeout(5_000),
    });
    return res.status === 202;
  } catch {
    return false;
  }
}
