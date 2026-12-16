/**
 * Limits for expensive customer operations (Milestone 6 Stage 1): signed download links (each one
 * re-hashes the stored file), completeness recalculation, PIF export packages and GDPR data
 * exports (separate buckets, D52). The windows are fixed, so up to twice a maximum can pass across a
 * window boundary (documented in docs/security/security-model.md §4); the maxima are configuration (lib/config.ts) and PLACEHOLDER values until the owner sets
 * fair-use limits.
 */
import 'server-only';
import { serverEnv } from '@/lib/config';
import { serviceClient } from '@/lib/database/service';

export type ActionLimit = 'download' | 'completeness' | 'package' | 'data-export';

function limitFor(kind: ActionLimit) {
  const env = serverEnv();
  switch (kind) {
    case 'download':
      return { max: env.DOWNLOADS_PER_HOUR, windowSeconds: 3600 };
    case 'completeness':
      return { max: env.COMPLETENESS_REFRESHES_PER_HOUR, windowSeconds: 3600 };
    case 'package':
      return { max: env.EXPORTS_PER_DAY, windowSeconds: 86_400 };
    case 'data-export':
      // Its own bucket (decision D52, finding N6): package requests cannot use it up.
      return { max: env.DATA_EXPORTS_PER_DAY, windowSeconds: 86_400 };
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
