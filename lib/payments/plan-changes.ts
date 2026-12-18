/**
 * Stage 7.4b — plan changes at renewal (docs/reviews/milestone-7-stage-4b-technical-specification.md).
 *
 * A request is reserved in the database (`begin_plan_change`, `pending`), the Stripe schedule is
 * created and configured with no database transaction open, and the request is then confirmed
 * (`open`). Stripe makes the change at the renewal; `observe_subscription` accepts it (§5). Every
 * Stripe call here goes through `StripeApi`; development and CI use the in-memory fake only. Real
 * schedule operations need gate G-2 (§8.8) and the `plan_changes` switch stays off.
 *
 * Nothing here grants, consumes, voids or moves credits. Credits follow paid regular invoices only.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { BillingError, toBillingError } from './errors';
import { idOf, type SchedulePhasesUpdate, type StripeApi, type Subscription, type SubscriptionSchedule } from './stripe';

/**
 * Version of the legacy irreversibility confirmation the customer accepted (P11). Its wording is
 * provisional and awaits legal review (D30).
 */
export const LEGACY_CONFIRMATION_VERSION = 'legacy-switch-confirmation-v1-draft';

export type PlanChangeDeps = {
  api: StripeApi;
  db: SupabaseClient;
  allowLive: boolean;
  /** The clock for the customer withdrawal pre-check (tests inject one); the database decides. */
  now?: () => Date;
};

export type PlanChangeRequest = {
  request_id: string;
  status: 'pending' | 'open' | 'applied' | 'withdrawn' | 'failed' | 'superseded' | 'stalled' | 'closed';
  status_reason: string | null;
  mode: 'create' | 'replace';
  schedule_id: string | null;
  supersedes_request_id: string | null;
  stripe_subscription_id: string;
  from_stripe_price_id: string;
  to_stripe_price_id: string;
  effective_at: string;
  cutoff_at: string;
  requested_at: string;
  owner: boolean;
  released: boolean;
  duplicate?: boolean;
  outcome?: string;
};

const unixOf = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

async function rpc<T>(db: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

/** A database refusal as a customer-facing billing error (codes only, never detail). */
function asBillingError(e: unknown): BillingError {
  if (e instanceof BillingError) return e;
  return toBillingError(e instanceof Error ? e.message : undefined);
}

/**
 * True when Stripe answered with an HTTP error (the request was refused and changed nothing). A
 * connection failure or timeout has no status: the outcome is unknown, so the request is left
 * `pending` for the resolver (§6.4) instead of being failed.
 */
export function definiteStripeRefusal(e: unknown): boolean {
  const code = (e as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === 'number' && code >= 400 && code < 500;
}

function assertTestMode(obj: { livemode?: boolean } | null | undefined, allowLive: boolean) {
  if (obj?.livemode && !allowLive) throw new BillingError('BILLING_UNAVAILABLE');
}

export async function planChangesEnabled(db: SupabaseClient): Promise<boolean> {
  return rpc<boolean>(db, 'plan_changes_enabled', {});
}

/** The live subscription as `begin_plan_change` compares it with the stored one (§6.3). */
export function liveState(sub: Subscription) {
  const item = sub.items?.data?.[0];
  return {
    subscription_id: sub.id,
    status: sub.status,
    price: item?.price?.id ?? null,
    anchor: new Date(sub.billing_cycle_anchor * 1000).toISOString(),
    current_period_end: item ? new Date(item.current_period_end * 1000).toISOString() : null,
    cancel_at: sub.cancel_at === null ? null : new Date(sub.cancel_at * 1000).toISOString(),
    cancel_at_period_end: sub.cancel_at_period_end,
    schedule: idOf(sub.schedule as string | { id: string } | null),
  };
}

/** Phase prices of a schedule (one item each, as PIF Studio configures them). */
const phasePrice = (ph: SubscriptionSchedule['phases'][number] | undefined) =>
  ph ? idOf(ph.items?.[0]?.price as string | { id: string } | null | undefined) : null;

/**
 * The only schedule configuration PIF Studio sends (§8.2, the P14-verified shape). Any deviation
 * needs a new test-mode verification.
 */
export function scheduleConfig(phaseStart: number, r: PlanChangeRequest, currentPrice: string): SchedulePhasesUpdate {
  return {
    end_behavior: 'release',
    proration_behavior: 'none',
    phases: [
      { start_date: phaseStart, end_date: unixOf(r.effective_at), items: [{ price: currentPrice, quantity: 1 }] },
      {
        items: [{ price: r.to_stripe_price_id, quantity: 1 }],
        duration: { interval: 'month', interval_count: 1 },
        proration_behavior: 'none',
      },
    ],
  };
}

/** Releases a schedule this request owns and fails the request (Stripe keeps the current plan). */
async function releaseAndFail(deps: PlanChangeDeps, r: PlanChangeRequest, scheduleId: string, reason: string) {
  try {
    await deps.api.releaseSchedule(scheduleId, `plan-change:release:${r.request_id}`);
  } catch (e) {
    // Release outcome unknown: the request stays pending for the resolver (owned schedule).
    if (!definiteStripeRefusal(e)) throw e;
  }
  await rpc(deps.db, 'fail_plan_change', { p_request: r.request_id, p_reason: reason });
  const s = await deps.api.retrieveSubscriptionSchedule(scheduleId).catch(() => null);
  if (s && ['released', 'canceled', 'completed', 'aborted'].includes(s.status)) {
    await rpc(deps.db, 'mark_plan_change_released', { p_request: r.request_id, p_stripe_event: null });
  }
}

export type RequestPlanChangeInput = {
  organisationId: string;
  actorId: string;
  targetKey: string;
  legacyConfirmationVersion: string | null;
  idempotencyKey: string;
};

/**
 * Request (or replace) a plan change taking effect at the next renewal. The switch is read first,
 * before any Stripe call; the database refusal stays authoritative (§6.5).
 */
export async function requestPlanChange(deps: PlanChangeDeps, input: RequestPlanChangeInput): Promise<PlanChangeRequest> {
  if (!(await planChangesEnabled(deps.db))) throw new BillingError('FEATURE_DISABLED');

  const { data: stored, error } = await deps.db
    .from('subscriptions')
    .select('stripe_subscription_id')
    .eq('organisation_id', input.organisationId)
    .not('status', 'in', '(canceled,incomplete_expired)')
    .maybeSingle();
  if (error) throw new BillingError('UNEXPECTED');
  if (!stored?.stripe_subscription_id) throw new BillingError('NOT_ACTIVE');

  const live = await deps.api.retrieveSubscription(stored.stripe_subscription_id as string);
  assertTestMode(live, deps.allowLive);

  let r: PlanChangeRequest;
  try {
    r = await rpc<PlanChangeRequest>(deps.db, 'begin_plan_change', {
      p_org: input.organisationId,
      p_actor: input.actorId,
      p_target_key: input.targetKey,
      p_legacy_confirmation_version: input.legacyConfirmationVersion,
      p_idempotency_key: input.idempotencyKey,
      p_live: liveState(live),
    });
  } catch (e) {
    throw asBillingError(e);
  }
  // A repeated submission: the first one owns the Stripe work (or the resolver finishes it).
  if (r.duplicate) return r;
  return r.mode === 'replace'
    ? replaceSchedule(deps, r, live, input.organisationId)
    : createSchedule(deps, r, live, input.organisationId);
}

async function createSchedule(deps: PlanChangeDeps, r: PlanChangeRequest, live: Subscription, org: string) {
  let sched: SubscriptionSchedule;
  try {
    sched = await deps.api.createScheduleFromSubscription(
      live.id,
      { pif_request_id: r.request_id, organisation_id: org },
      `plan-change:create:${r.request_id}`,
    );
  } catch (e) {
    if (definiteStripeRefusal(e)) {
      await rpc(deps.db, 'fail_plan_change', { p_request: r.request_id, p_reason: 'stripe_error' });
      throw new BillingError('RECONCILING');
    }
    throw new BillingError('PROCESSING'); // unknown outcome: the resolver settles the request
  }
  assertTestMode(sched, deps.allowLive);
  // Persist the id immediately, before any further Stripe call (§6.4 step 2).
  await rpc(deps.db, 'record_plan_change_schedule', { p_request: r.request_id, p_schedule_id: sched.id });

  const phase0 = sched.phases?.[0];
  if (!phase0 || phasePrice(phase0) !== r.from_stripe_price_id || phase0.end_date !== unixOf(r.effective_at)) {
    await releaseAndFail(deps, r, sched.id, 'RECONCILING');
    throw new BillingError('RECONCILING');
  }
  try {
    const updated = await deps.api.updateSchedulePhases(
      sched.id,
      scheduleConfig(phase0.start_date, r, r.from_stripe_price_id),
      `plan-change:update:${r.request_id}`,
    );
    assertTestMode(updated, deps.allowLive);
  } catch (e) {
    if (e instanceof BillingError) throw e;
    if (definiteStripeRefusal(e)) {
      await releaseAndFail(deps, r, sched.id, 'stripe_error');
      throw new BillingError('RECONCILING');
    }
    throw new BillingError('PROCESSING');
  }
  return confirm(deps, r, sched.id, true, org);
}

async function replaceSchedule(deps: PlanChangeDeps, r: PlanChangeRequest, live: Subscription, org: string) {
  const scheduleId = r.schedule_id as string;
  let sched: SubscriptionSchedule;
  try {
    sched = await deps.api.retrieveSubscriptionSchedule(scheduleId);
  } catch (e) {
    if (definiteStripeRefusal(e)) {
      await rpc(deps.db, 'fail_plan_change', { p_request: r.request_id, p_reason: 'stripe_error' });
      throw new BillingError('RECONCILING');
    }
    throw new BillingError('PROCESSING');
  }
  assertTestMode(sched, deps.allowLive);
  const phase1 = sched.phases?.[0];
  if (
    sched.status !== 'active' ||
    idOf(sched.subscription as string | { id: string } | null) !== live.id ||
    !phase1 ||
    phasePrice(phase1) !== r.from_stripe_price_id ||
    phase1.end_date !== unixOf(r.effective_at)
  ) {
    // The schedule is not the one the open request configured: nothing is sent to Stripe.
    await rpc(deps.db, 'fail_plan_change', { p_request: r.request_id, p_reason: 'RECONCILING' });
    throw new BillingError('RECONCILING');
  }
  try {
    const updated = await deps.api.updateSchedulePhases(
      scheduleId,
      scheduleConfig(phase1.start_date, r, r.from_stripe_price_id),
      `plan-change:update:${r.request_id}`,
    );
    assertTestMode(updated, deps.allowLive);
  } catch (e) {
    if (e instanceof BillingError) throw e;
    if (definiteStripeRefusal(e)) {
      // Phase 2 is unchanged: the replaced request stays open and the owner.
      await rpc(deps.db, 'fail_plan_change', { p_request: r.request_id, p_reason: 'stripe_error' });
      throw new BillingError('RECONCILING');
    }
    throw new BillingError('PROCESSING');
  }
  return confirm(deps, r, scheduleId, false, org);
}

async function confirm(deps: PlanChangeDeps, r: PlanChangeRequest, scheduleId: string, created: boolean, org: string) {
  try {
    const res = await rpc<PlanChangeRequest>(deps.db, 'confirm_plan_change', {
      p_request: r.request_id,
      p_schedule_id: scheduleId,
    });
    if (res.status === 'failed') throw new BillingError('RECONCILING'); // replaced request closed meanwhile
    return res;
  } catch (e) {
    if (e instanceof BillingError) throw e;
    const err = asBillingError(e);
    if (err.code === 'FEATURE_DISABLED' || err.code === 'CUTOFF_PASSED') {
      if (created) {
        await releaseAndFail(deps, r, scheduleId, err.code === 'FEATURE_DISABLED' ? 'feature_disabled' : 'cutoff_passed');
      } else {
        // A replacement created nothing; phase 2 may now name the new target. The replaced request
        // stays the owner and acceptance fails closed (step 5) if Stripe transitions (§6.4).
        await rpc(deps.db, 'fail_plan_change', {
          p_request: r.request_id,
          p_reason: err.code === 'FEATURE_DISABLED' ? 'feature_disabled' : 'cutoff_passed',
        });
        await rpc(deps.db, 'record_billing_review', {
          p_org: org,
          p_object: `plan_change_requests:${r.request_id}`,
          p_reason: 'plan change replacement not confirmed; schedule phase 2 may name the unconfirmed target',
        });
      }
    }
    throw err;
  }
}

/**
 * Customer withdrawal (§6.4): the checks the database makes are made first, so a refused
 * withdrawal never releases the schedule; then release, withdraw and confirm the release.
 */
export async function withdrawPlanChange(
  deps: PlanChangeDeps,
  input: { organisationId: string; actorId: string; requestId: string },
): Promise<PlanChangeRequest> {
  if (!(await planChangesEnabled(deps.db))) throw new BillingError('FEATURE_DISABLED');
  const { data: r, error } = await deps.db
    .from('plan_change_requests')
    .select('id, organisation_id, status, stripe_schedule_id, cutoff_at, schedule_owned_from, schedule_owned_until')
    .eq('id', input.requestId)
    .maybeSingle();
  if (error) throw new BillingError('UNEXPECTED');
  if (!r || r.organisation_id !== input.organisationId) throw new BillingError('FORBIDDEN');
  if (r.status !== 'open' || !r.stripe_schedule_id) throw new BillingError('RECONCILING');
  if ((deps.now?.() ?? new Date()).getTime() >= new Date(r.cutoff_at as string).getTime()) {
    throw new BillingError('CUTOFF_PASSED');
  }
  const { count } = await deps.db
    .from('plan_change_requests')
    .select('id', { count: 'exact', head: true })
    .eq('supersedes_request_id', r.id)
    .eq('status', 'pending');
  if (count) throw new BillingError('PROCESSING');

  try {
    const released = await deps.api.releaseSchedule(r.stripe_schedule_id as string, `plan-change:release:${r.id}`);
    assertTestMode(released, deps.allowLive);
  } catch (e) {
    if (e instanceof BillingError) throw e;
    throw new BillingError('PROCESSING'); // nothing changed in the database; Stripe events reconcile
  }
  let res: PlanChangeRequest;
  try {
    res = await rpc<PlanChangeRequest>(deps.db, 'withdraw_plan_change', {
      p_request: r.id,
      p_reason: 'customer',
      p_actor: input.actorId,
      p_stripe_event: null,
    });
  } catch (e) {
    // The schedule is released: the `released` event or reconciliation R withdraws the request.
    throw asBillingError(e);
  }
  await rpc(deps.db, 'mark_plan_change_released', { p_request: r.id, p_stripe_event: null });
  return res;
}

// ---------------------------------------------------------------------------
// Release after acceptance or a system withdrawal (job `billing_schedule_release`, §8.5)
// ---------------------------------------------------------------------------
export type ReleaseResult = 'released' | 'already_released' | 'not_owner' | 'not_ready' | 'review';

export async function releaseOwnedSchedule(deps: PlanChangeDeps, requestId: string): Promise<ReleaseResult> {
  const { data: r, error } = await deps.db
    .from('plan_change_requests')
    .select('id, organisation_id, status, stripe_schedule_id, stripe_subscription_id, schedule_owned_from, schedule_owned_until')
    .eq('id', requestId)
    .maybeSingle();
  if (error) throw new Error(`plan_change_requests: ${error.message}`);
  // Ownership ended (or never started): no Stripe call. A superseded request never releases.
  if (!r || !r.stripe_schedule_id || !r.schedule_owned_from || r.schedule_owned_until) return 'not_owner';
  if (r.status === 'pending' || r.status === 'open') return 'not_ready';
  const sched = await deps.api.retrieveSubscriptionSchedule(r.stripe_schedule_id as string);
  assertTestMode(sched, deps.allowLive);
  if (['released', 'canceled', 'completed', 'aborted'].includes(sched.status)) {
    await rpc(deps.db, 'mark_plan_change_released', { p_request: r.id, p_stripe_event: null });
    return 'already_released';
  }
  if (idOf(sched.subscription as string | { id: string } | null) !== r.stripe_subscription_id) {
    await rpc(deps.db, 'record_billing_review', {
      p_org: r.organisation_id,
      p_object: `plan_change_requests:${r.id}`,
      p_reason: 'owned schedule is attached to another subscription',
    });
    return 'review';
  }
  await deps.api.releaseSchedule(r.stripe_schedule_id as string, `schedule-release:${r.id}`);
  await rpc(deps.db, 'mark_plan_change_released', { p_request: r.id, p_stripe_event: null });
  return 'released';
}
