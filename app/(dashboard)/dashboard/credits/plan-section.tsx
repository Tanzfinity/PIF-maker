import { randomUUID } from 'node:crypto';
import { ActionForm, type ActionState } from '@/components/forms/action-form';
import { Button } from '@/components/ui/form';
import { formatGBP, planLabel } from '@/lib/payments/pricing';
import { mayRequest, planSectionState, type PlanRequestRow } from '@/lib/payments/plan-change-view';

/**
 * Stage 7.4b (§12): plan changes at renewal. Rendered only when the `plan_changes` switch is on and
 * the user is an owner or administrator; the server actions and the database refuse independently.
 * The current plan is never taken from a request (§12 rule).
 */
type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

export type PlanOption = { key: string; credits: number; amountMinor: number };

const day = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Europe/London' }).format(new Date(iso));

const LEGACY = new Set(['plan_monthly', 'plan_annual']);

export function PlanChangeSection({
  organisationId,
  currentKey,
  currentPeriodEnd,
  status,
  cancelAtPeriodEnd,
  requests,
  productKeys,
  options,
  requestAction,
  withdrawAction,
  now = new Date(),
}: {
  organisationId: string;
  currentKey: string | undefined;
  currentPeriodEnd: string | null;
  status: string | null;
  cancelAtPeriodEnd: boolean;
  requests: PlanRequestRow[];
  productKeys: Map<string, string>;
  options: PlanOption[];
  requestAction: Action;
  withdrawAction: Action;
  now?: Date;
}) {
  const state = planSectionState(requests, now);
  const keyOf = (id: string) => productKeys.get(id);
  const targets = options.filter((o) => o.key !== currentKey);
  const legacy = currentKey !== undefined && LEGACY.has(currentKey);
  const canRequest = mayRequest(state, cancelAtPeriodEnd, status) && targets.length > 0 && currentPeriodEnd !== null;

  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-ink/10 pt-4" data-testid="plan-change">
      <h3 className="text-sm font-medium">Change plan</h3>

      {cancelAtPeriodEnd && (
        <p className="text-sm text-ink/70" data-testid="plan-change-cancellation">
          Plan changes are unavailable while cancellation is scheduled.
        </p>
      )}

      {state.kind === 'processing' && (
        <p className="text-sm" role="status" data-testid="plan-change-processing">
          Processing your request…
        </p>
      )}

      {state.kind === 'reconciling' && (
        <p className="text-sm" role="status" data-testid="plan-change-reconciling">
          Your plan change is being confirmed with our payment provider.
        </p>
      )}

      {state.kind === 'requested' && (
        <div className="flex flex-col gap-2" data-testid="plan-change-requested">
          <p className="text-sm">
            Requested: {planLabel(keyOf(state.request.to_product_id))} from {day(state.request.effective_at)}. Your
            current plan stays active until then.
          </p>
          {state.afterCutoff ? (
            <p className="text-sm text-ink/70" data-testid="plan-change-after-cutoff">
              Changes close one hour before renewal; this request will take effect on {day(state.request.effective_at)}.
            </p>
          ) : (
            <ActionForm action={withdrawAction} className="flex flex-col gap-2" testId="plan-change-withdraw">
              <input type="hidden" name="organisation_id" value={organisationId} />
              <input type="hidden" name="request_id" value={state.request.id} />
              <Button variant="secondary">Withdraw request</Button>
            </ActionForm>
          )}
        </div>
      )}

      {state.kind === 'applied' && state.request.applied_at && (
        <p className="text-sm text-ink/70" data-testid="plan-change-applied">
          Changed from {planLabel(keyOf(state.request.from_product_id))} on {day(state.request.applied_at)}.
        </p>
      )}

      {state.kind === 'withdrawn' && (
        <p className="text-sm text-ink/70" data-testid="plan-change-withdrawn">
          Your request to change to {planLabel(keyOf(state.request.to_product_id))} was {state.reason}. Your current
          plan continues.
        </p>
      )}

      {state.kind === 'failed' && (
        <p className="text-sm text-ink/70" data-testid="plan-change-failed">
          Your request to change to {planLabel(keyOf(state.request.to_product_id))} could not be scheduled. Your current
          plan continues and nothing was charged.
        </p>
      )}

      {canRequest && currentPeriodEnd && (
        <ActionForm action={requestAction} className="flex flex-col gap-3" testId="plan-change-request">
          <input type="hidden" name="organisation_id" value={organisationId} />
          <input type="hidden" name="nonce" value={randomUUID()} />
          <label className="flex flex-col gap-1 text-sm">
            {state.kind === 'requested' ? 'Choose a different plan instead' : 'New plan'}
            <select name="target_key" required className="rounded-md border border-ink/20 bg-white px-3 py-2">
              {targets.map((o) => (
                <option key={o.key} value={o.key}>
                  {planLabel(o.key)} · {formatGBP(o.amountMinor)}/month · {o.credits} PIF credits every month
                </option>
              ))}
            </select>
          </label>
          <p className="text-sm text-ink/70">
            From {planLabel(currentKey)} to the plan you choose on {day(currentPeriodEnd)}, at your next renewal. There
            is no partial charge, and your current credits are unchanged. If you need credits now, you can buy a credit
            pack below.
          </p>
          {legacy && (
            <label className="flex items-start gap-2 text-sm" data-testid="plan-change-legacy">
              <input type="checkbox" name="legacy_confirmation" value="yes" required className="mt-1" />
              <span>
                I understand that my current plan is no longer offered: after this change I cannot switch back to it.
              </span>
            </label>
          )}
          <Button>{state.kind === 'requested' ? 'Replace request' : 'Confirm plan change'}</Button>
        </ActionForm>
      )}
    </div>
  );
}
