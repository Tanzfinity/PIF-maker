/**
 * Limits for expensive customer operations (Milestone 6 Stage 1): signed download links (each one
 * re-hashes the stored file), completeness recalculation, and export packages. The windows are
 * fixed; the maxima are configuration (lib/config.ts) and PLACEHOLDER values until the owner sets
 * fair-use limits.
 */
import 'server-only';
import { serverEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';

export type ActionLimit = 'download' | 'completeness' | 'export';

function limitFor(kind: ActionLimit) {
  const env = serverEnv();
  switch (kind) {
    case 'download':
      return { max: env.DOWNLOADS_PER_HOUR, windowSeconds: 3600 };
    case 'completeness':
      return { max: env.COMPLETENESS_REFRESHES_PER_HOUR, windowSeconds: 3600 };
    case 'export':
      return { max: env.EXPORTS_PER_DAY, windowSeconds: 86_400 };
  }
}

/** True when the request is within the limit (one unit is consumed); false when it is not. */
export async function withinLimit(kind: ActionLimit, subject: string): Promise<boolean> {
  const { max, windowSeconds } = limitFor(kind);
  const { data, error } = await serviceClient().rpc('consume_rate_limit', {
    p_key: `${kind}:${subject}`,
    p_window_seconds: windowSeconds,
    p_max: max,
  });
  return !error && data === true;
}
