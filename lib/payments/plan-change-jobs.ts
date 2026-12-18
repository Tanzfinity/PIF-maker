/**
 * Stage 7.4b jobs (docs/reviews/milestone-7-stage-4b-technical-specification.md §8.5, §8.5a):
 *   - `billing_schedule_release`: release a schedule its request still owns (after acceptance or a
 *     system withdrawal), then confirm the release;
 *   - `billing_plan_change_resolve`: settle a `pending` request (§6.4);
 *   - `billing_plan_change_sweep` (hourly): `sweep_plan_changes`, reconciliation R for subscriptions
 *     with an open request, resolver for stale `pending` requests, and release confirmation.
 * All run on billing lane 0. All are idempotent and credit-free. Stripe calls go through
 * `StripeApi` (the fake in tests; real calls need gate G-2).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { queueBillingEmail } from './emails';
import { confirmReleaseIfDone, releaseOwnedSchedule, resolvePendingPlanChange, reviewAndAlert } from './plan-changes';
import { enqueueResolve, enqueueScheduleRelease, observeSubscription, type WebhookDeps } from './webhook';

export const PLAN_CHANGE_SWEEP_PAUSE_MS = 100;

export async function scheduleReleaseJob(deps: WebhookDeps, requestId: string) {
  return { result: await releaseOwnedSchedule(deps, requestId) };
}

export async function planChangeResolveJob(deps: WebhookDeps, requestId: string) {
  return { result: await resolvePendingPlanChange(deps, requestId) };
}

type SweepResult = {
  stalled: number;
  pending: string[];
  open: { request_id: string; organisation_id: string; stripe_subscription_id: string }[];
  unreleased: string[];
};

async function status(db: SupabaseClient, id: string): Promise<string | null> {
  const { data, error } = await db.from('plan_change_requests').select('status').eq('id', id).maybeSingle();
  if (error) throw new Error(`plan_change_requests: ${error.message}`);
  return (data?.status as string | undefined) ?? null;
}

async function jobStatus(db: SupabaseClient, key: string): Promise<string | null> {
  const { data, error } = await db.from('jobs').select('status').eq('idempotency_key', key).maybeSingle();
  if (error) throw new Error(`jobs: ${error.message}`);
  return (data?.status as string | undefined) ?? null;
}

/**
 * One sweep run. Returns `{scanned, stalled, withdrawn, errors}` for monitoring. A failure on one
 * request is counted and the run continues; the next hour's run repeats anything unfinished.
 */
export async function planChangeSweep(
  deps: WebhookDeps,
  opts: { beforeEach?: () => void; pauseMs?: number; sleep?: (ms: number) => Promise<void>; now?: Date } = {},
) {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const { data, error } = await deps.db.rpc('sweep_plan_changes', { p_now: opts.now?.toISOString() ?? null });
  if (error) throw new Error(`sweep_plan_changes: ${error.message}`);
  const res = data as SweepResult;
  const out = { scanned: 0, stalled: res.stalled, withdrawn: 0, resolving: 0, released: 0, errors: 0 };

  // Reconciliation R (and acceptance, step E) for each subscription with an open request.
  for (const [i, o] of res.open.entries()) {
    opts.beforeEach?.();
    if (i > 0 && opts.pauseMs) await sleep(opts.pauseMs);
    out.scanned++;
    try {
      await observeSubscription(o.stripe_subscription_id, deps);
      if ((await status(deps.db, o.request_id)) === 'withdrawn') out.withdrawn++;
    } catch {
      out.errors++;
    }
  }
  // Stale pending requests: the resolver (no delay; they are already older than 15 minutes).
  for (const id of res.pending) {
    try {
      await enqueueResolve(deps.db, null, id, 0);
      out.resolving++;
    } catch {
      out.errors++;
    }
  }
  // Owners whose release is not confirmed: confirm read-only, or (re)start the release job; a dead
  // release job raises one staff review (new requests stay refused until the release is confirmed).
  for (const id of res.unreleased) {
    opts.beforeEach?.();
    try {
      if (await confirmReleaseIfDone(deps, id)) {
        out.released++;
        continue;
      }
      const job = await jobStatus(deps.db, `schedule_release:${id}`);
      if (job === null) {
        await enqueueScheduleRelease(deps.db, null, id);
      } else if (job === 'dead') {
        const { data: row } = await deps.db
          .from('plan_change_requests')
          .select('organisation_id')
          .eq('id', id)
          .single();
        await reviewAndAlert(
          deps.db,
          (row?.organisation_id as string | undefined) ?? null,
          `plan_change_requests:${id}:release`,
          'plan change schedule release failed; new plan changes stay refused until it is confirmed',
        );
      }
    } catch {
      out.errors++;
    }
  }
  // §13: every stalled request alerts staff once. sweep_plan_changes has already recorded the review
  // (`plan_change_requests:<id>`); the alert's job key is unique per object, so repeats are no-ops.
  try {
    const { data: stalled, error: e2 } = await deps.db
      .from('plan_change_requests')
      .select('id, organisation_id')
      .eq('status', 'stalled')
      .limit(100);
    if (e2) throw new Error(e2.message);
    for (const r of stalled ?? []) {
      await queueBillingEmail(deps.db, r.organisation_id as string, {
        template: 'billing_review_alert',
        object: `plan_change_requests:${r.id as string}`,
        reason: 'plan change not applied by Stripe at the renewal (stalled)',
      });
    }
  } catch {
    out.errors++;
  }
  return out;
}
