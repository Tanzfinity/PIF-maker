import { randomUUID } from 'node:crypto';
import { ActionForm, type ActionState } from '@/components/forms/action-form';
import { formatDate, formatMoney } from '@/components/dashboard/format';
import { Button, controlClass } from '@/components/ui/form';
import { planText } from '@/lib/i18n/pinned-strings';
import { getT } from '@/lib/i18n/server';
import { planLabel } from '@/lib/payments/pricing';
import { mayRequest, planSectionState, type PlanRequestRow } from '@/lib/payments/plan-change-view';

/**
 * Stage 7.4b (§12): plan changes at renewal. Rendered only when the `plan_changes` switch is on and
 * the user is an owner or administrator; the server actions and the database refuse independently.
 * The current plan is never taken from a request (§12 rule).
 */
type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

export type PlanOption = { key: string; credits: number; amountMinor: number };

const LEGACY = new Set(['plan_monthly', 'plan_annual']);

export async function PlanChangeSection({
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
  const t = await getT();
  const day = (iso: string) => formatDate(t.locale, iso, 'long');
  const plan = (key: string | undefined) => planText(t, planLabel(key));
  const state = planSectionState(requests, now);
  const keyOf = (id: string) => productKeys.get(id);
  const targets = options.filter((o) => o.key !== currentKey);
  const legacy = currentKey !== undefined && LEGACY.has(currentKey);
  const canRequest = mayRequest(state, cancelAtPeriodEnd, status) && targets.length > 0 && currentPeriodEnd !== null;

  return (
    <div className="flex max-w-xl flex-col gap-3 border-t border-line pt-5" data-testid="plan-change">
      <h3 className="text-base">{t('Change plan')}</h3>

      {cancelAtPeriodEnd && (
        <p className="text-muted" data-testid="plan-change-cancellation">
          {t('Plan changes are unavailable while cancellation is scheduled.')}
        </p>
      )}

      {state.kind === 'processing' && (
        <p role="status" data-testid="plan-change-processing">
          {t('Processing your request…')}
        </p>
      )}

      {state.kind === 'reconciling' && (
        <p role="status" data-testid="plan-change-reconciling">
          {t('Your plan change is being confirmed with our payment provider.')}
        </p>
      )}

      {state.kind === 'requested' && (
        <div className="flex flex-col gap-2" data-testid="plan-change-requested">
          <p>
            {t('Requested: {plan} from {date}. Your current plan stays active until then.', {
              plan: plan(keyOf(state.request.to_product_id)),
              date: day(state.request.effective_at),
            })}
          </p>
          {state.afterCutoff ? (
            <p className="text-muted" data-testid="plan-change-after-cutoff">
              {t('Changes close one hour before renewal; this request will take effect on {date}.', {
                date: day(state.request.effective_at),
              })}
            </p>
          ) : (
            <ActionForm
              action={withdrawAction}
              className="flex flex-col items-start gap-2"
              testId="plan-change-withdraw"
            >
              <input type="hidden" name="organisation_id" value={organisationId} />
              <input type="hidden" name="request_id" value={state.request.id} />
              <Button variant="secondary">{t('Withdraw request')}</Button>
            </ActionForm>
          )}
        </div>
      )}

      {state.kind === 'applied' && state.request.applied_at && (
        <p className="text-muted" data-testid="plan-change-applied">
          {t('Changed from {plan} on {date}.', {
            plan: plan(keyOf(state.request.from_product_id)),
            date: day(state.request.applied_at),
          })}
        </p>
      )}

      {state.kind === 'withdrawn' && (
        <p className="text-muted" data-testid="plan-change-withdrawn">
          {t('Your request to change to {plan} has ended: {reason}. Your current plan continues.', {
            plan: plan(keyOf(state.request.to_product_id)),
            reason: t(state.reason),
          })}
        </p>
      )}

      {state.kind === 'failed' && (
        <p className="text-muted" data-testid="plan-change-failed">
          {t(
            'Your request to change to {plan} could not be scheduled. Your current plan continues and nothing was charged.',
            { plan: plan(keyOf(state.request.to_product_id)) },
          )}
        </p>
      )}

      {canRequest && currentPeriodEnd && (
        <ActionForm action={requestAction} className="flex flex-col items-start gap-4" testId="plan-change-request">
          <input type="hidden" name="organisation_id" value={organisationId} />
          <input type="hidden" name="nonce" value={randomUUID()} />
          <label className="flex w-full flex-col gap-1.5 text-sm font-medium">
            {state.kind === 'requested' ? t('Choose a different plan instead') : t('New plan')}
            <select name="target_key" required className={`${controlClass} w-full`}>
              {targets.map((o) => (
                <option key={o.key} value={o.key}>
                  {t('{plan}: {price} and {credits} credits a month', {
                    plan: plan(o.key),
                    price: formatMoney(t.locale, o.amountMinor),
                    credits: o.credits,
                  })}
                </option>
              ))}
            </select>
          </label>
          <p className="text-muted">
            {t(
              'Your plan changes from {plan} to the one you choose on {date}, at your next renewal. There is no partial charge, and your current credits are unchanged. If you need credits now, you can buy a credit pack.',
              { plan: plan(currentKey), date: day(currentPeriodEnd) },
            )}
          </p>
          {legacy && (
            <label className="flex items-start gap-2" data-testid="plan-change-legacy">
              <input type="checkbox" name="legacy_confirmation" value="yes" required className="mt-1" />
              <span>
                {t(
                  'I understand that my current plan is no longer offered: after this change I cannot switch back to it.',
                )}
              </span>
            </label>
          )}
          <Button>{state.kind === 'requested' ? t('Replace request') : t('Confirm plan change')}</Button>
        </ActionForm>
      )}
    </div>
  );
}
