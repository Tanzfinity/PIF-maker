/**
 * M3 of the A1 monitoring requirements: how long each `request_generation` call takes and how it ends
 * (docs/operations/generation-monitoring.md). One log line per call, for the platform's own logs.
 *
 * The line holds a number and three fixed words, and nothing else. The arguments, the answer and the
 * error text never enter this module's output: they carry customer content and identifiers. That is
 * why nothing here takes free text or optional fields.
 */
import { toCreditError } from '@/lib/credits/errors';

export const REQUEST_RESULTS = ['accepted', 'repeated', 'refused', 'failed'] as const;
export const FAILURE_REASONS = [
  'none',
  'lock_timeout', // 55P03: the database gave up waiting for a lock
  'statement_timeout', // 57014: the whole call took too long; it may have been waiting for a lock
  'deadlock', // 40P01
  'no_answer', // the call did not come back: the request may have been accepted
  'other',
] as const;

export type GenerationMeasurement = {
  durationMs: number;
  result: (typeof REQUEST_RESULTS)[number];
  reason: (typeof FAILURE_REASONS)[number];
};

type Answer = { data: unknown; error: { message?: string; code?: string } | null };

const REASON_OF_SQLSTATE: Record<string, GenerationMeasurement['reason']> = {
  '55P03': 'lock_timeout',
  '57014': 'statement_timeout',
  '40P01': 'deadlock',
  '': 'no_answer', // supabase-js reports a network failure without a code
};
/** Outcomes for which nothing new was started (migration 3930 and before). */
const REPEATED = new Set(['duplicate', 'identical', 'in_progress']);

/** The fixed words for one answer. */
export function classifyAnswer({ data, error }: Answer): Pick<GenerationMeasurement, 'result' | 'reason'> {
  if (!error) {
    const outcome = (data as { outcome?: unknown } | null)?.outcome;
    return { result: REPEATED.has(outcome as string) ? 'repeated' : 'accepted', reason: 'none' };
  }
  // An answer of the function itself: a rule said no. Which one is deliberately not recorded.
  if (toCreditError(error.message).code !== 'UNEXPECTED') return { result: 'refused', reason: 'none' };
  const code = error.code ?? '';
  return { result: 'failed', reason: Object.hasOwn(REASON_OF_SQLSTATE, code) ? REASON_OF_SQLSTATE[code]! : 'other' };
}

/** Writes the line. A failure to write it never reaches the request. */
export function logGenerationRequest(m: GenerationMeasurement): void {
  try {
    console.info(
      JSON.stringify({
        source: 'metrics',
        event: 'request_generation',
        duration_ms: Number.isFinite(m.durationMs) ? Math.max(0, Math.round(m.durationMs)) : null,
        result: REQUEST_RESULTS.includes(m.result) ? m.result : 'failed',
        reason: FAILURE_REASONS.includes(m.reason) ? m.reason : 'other',
      }),
    );
  } catch {
    // Measuring is never a reason to fail.
  }
}

/** Runs one `request_generation` call, records it, and returns its answer (or error) unchanged. */
export async function measureGenerationRequest<T extends Answer>(call: () => PromiseLike<T>): Promise<T> {
  const start = performance.now();
  let answer: T;
  try {
    answer = await call();
  } catch (e) {
    logGenerationRequest({ durationMs: performance.now() - start, result: 'failed', reason: 'no_answer' });
    throw e;
  }
  logGenerationRequest({ durationMs: performance.now() - start, ...classifyAnswer(answer) });
  return answer;
}
