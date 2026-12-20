/**
 * Platform-administrator operations (N10-1, migration 20261219003880).
 *
 * The five privileged operations are called as the signed-in administrator, never with the service
 * role: pass the per-request user client (`await userClient()` from `@/lib/database/server`). The
 * database derives the administrator from the live Auth session (auth.uid(), the session row, its
 * aal2 level and the pinned TOTP factor) and refuses everything else. The service role has no
 * EXECUTE on these functions, so a service client always fails here.
 *
 * Kept free of Next.js imports so it can be tested against Supabase Auth with a real session.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

/** The database refused: not a platform administrator, or the session or factor check failed. */
export class AdminForbiddenError extends Error {
  constructor() {
    super('Platform administrator with a verified second factor required');
    this.name = 'AdminForbiddenError';
  }
}

/** Any other database error, passed through without changing its meaning. */
export class AdminRpcError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
    this.name = 'AdminRpcError';
  }
}

async function call<T>(client: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) {
    // The database raises one generic refusal (42501) for every identity failure; the detail is
    // logged server-side only.
    if (error.code === '42501') throw new AdminForbiddenError();
    throw new AdminRpcError(error.message, error.code);
  }
  return data as T;
}

/** Administrative credit adjustment; needs a TOTP verification within the last 15 minutes (OQ-6). */
export function adminAdjustCredits(
  client: SupabaseClient,
  input: { organisationId: string; quantity: number; reason: string; idempotencyKey: string },
) {
  return call<Record<string, unknown>>(client, 'admin_adjust_credits', {
    p_org: input.organisationId,
    p_quantity: input.quantity,
    p_reason: input.reason,
    p_key: input.idempotencyKey,
  });
}

export function cancelJob(client: SupabaseClient, input: { jobId: string; reason: string }) {
  return call<boolean>(client, 'cancel_job', { p_job_id: input.jobId, p_reason: input.reason });
}

export function requeueJob(client: SupabaseClient, input: { jobId: string; reason: string }) {
  return call<boolean>(client, 'requeue_job', { p_job_id: input.jobId, p_reason: input.reason });
}

export function resolveSubscriptionChange(
  client: SupabaseClient,
  input: { changeId: string; outcome: string; note: string },
) {
  return call<Record<string, unknown>>(client, 'resolve_subscription_change', {
    p_change: input.changeId,
    p_outcome: input.outcome,
    p_note: input.note,
  });
}

export function resolveStalledPlanChange(client: SupabaseClient, input: { requestId: string; note: string }) {
  return call<Record<string, unknown>>(client, 'resolve_stalled_plan_change', {
    p_request: input.requestId,
    p_note: input.note,
  });
}
