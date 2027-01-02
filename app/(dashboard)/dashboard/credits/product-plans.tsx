import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { RefreshWhilePending } from '@/components/billing/refresh-while-pending';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { formatDate, formatMoney } from '@/components/dashboard/format';
import { PlacesNote } from '@/components/dashboard/places-note';
import { Section } from '@/components/dashboard/section';
import { ActionForm } from '@/components/forms/action-form';
import { ButtonLink } from '@/components/ui/button-link';
import { Badge, Button, PageTitle } from '@/components/ui/form';
import { Table, Td, Th } from '@/components/ui/table';
import { hasRole, requireUser } from '@/lib/auth/session';
import { getCreditSummary } from '@/lib/credits';
import { getT } from '@/lib/i18n/server';
import { billingConfigured } from '@/lib/payments/checkout';
import { BILLING_ERROR_MESSAGES, BillingError } from '@/lib/payments/errors';
import { formatPrice } from '@/lib/marketing/pricing';
import type { selectedOrganisation } from '@/lib/pif/context';
import { productAllowance } from '@/lib/plans/allowance';
import { planOverview, quoteChange, type PlanOverview } from '@/lib/plans/billing';
import {
  planAmount,
  planOf,
  PLANS,
  SCENTS_PER_PRODUCT,
  type PaidPlanKey,
  type PlanInterval,
} from '@/lib/plans/catalogue';
import { buyPlan, confirmPlan, keepCurrentPlan, openBillingPortal } from '../_actions/billing';

type T = Awaited<ReturnType<typeof getT>>;
const NOTE = 'max-w-[90ch] rounded-lg px-4 py-3';
type Subscription = NonNullable<PlanOverview['subscription']>;
type Organisation = NonNullable<Awaited<ReturnType<typeof selectedOrganisation>>['selected']>;

/** "Studio, yearly": plan names are names and are not translated. */
const planLabel = (t: T, plan: PaidPlanKey, period: PlanInterval) =>
  period === 'month'
    ? t('{plan}, monthly', { plan: planOf(plan).name })
    : t('{plan}, yearly', { plan: planOf(plan).name });
const priceText = (t: T, plan: PaidPlanKey, period: PlanInterval) => {
  const price = formatMoney(t.locale, planAmount(planOf(plan), period));
  return period === 'month' ? t('{price} a month', { price }) : t('{price} a year', { price });
};
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function Hidden({ values }: { values: Record<string, string | number> }) {
  return Object.entries(values).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
}

/** What the customer agrees to: shown before anything is charged or changed. */
async function Review({
  t,
  organisationId,
  userId,
  current,
  plan,
  period,
}: {
  t: T;
  organisationId: string;
  userId: string;
  current: Subscription;
  plan: PaidPlanKey;
  period: PlanInterval;
}) {
  const back = (
    <ButtonLink href="/dashboard/credits" variant="secondary">
      {t('Back to my plan')}
    </ButtonLink>
  );
  let q;
  try {
    q = await quoteChange({ organisationId, actorId: userId, plan, interval: period });
  } catch (e) {
    if (!(e instanceof BillingError)) console.error('plan quote failed', e instanceof Error ? e.name : 'unknown');
    return (
      <div className="flex flex-col items-start gap-4">
        <p role="alert" className="text-red-800">
          {t(BILLING_ERROR_MESSAGES[e instanceof BillingError ? e.code : 'UNEXPECTED'])}
        </p>
        {back}
      </div>
    );
  }
  const used = (await productAllowance(organisationId, userId)).products;
  const limit = planOf(plan).products;
  const yearly = period === 'year' && current.period === 'month';
  return (
    <Section title={t('Change to {plan}', { plan: planLabel(t, plan, period) })}>
      <div data-testid="plan-review" className="flex max-w-[70ch] flex-col gap-4">
        {q.timing === 'now' ? (
          <>
            <p className="text-lg font-semibold">
              {t('You pay {amount} now', { amount: formatMoney(t.locale, Math.max(0, q.total)) })}
            </p>
            <p>
              {yearly
                ? t(
                    'This is the yearly price, less what is left of the time you already paid for. Your year starts today.',
                  )
                : t('This is the difference for the rest of the time you already paid for.')}{' '}
              {t('After that the plan costs {price} and renews until you cancel.', {
                price: priceText(t, plan, period),
              })}
            </p>
          </>
        ) : (
          <>
            <p className="text-lg font-semibold">{t('You pay nothing now')}</p>
            <p>
              {t('You keep your present plan until {date}. From then on you pay {price}, until you cancel.', {
                date: formatDate(t.locale, q.periodEnd),
                price: priceText(t, plan, period),
              })}
            </p>
          </>
        )}
        {q.timing === 'now' && q.total > 0 && q.total < 30 && (
          <p>{t('Stripe adds amounts this small to your next payment.')}</p>
        )}
        {q.timing === 'now' && current.next_plan && current.next_period && (
          <p className="text-amber-900">
            {t('This takes back your planned change to {plan}, even if the payment does not go through.', {
              plan: planLabel(t, current.next_plan, current.next_period),
            })}
          </p>
        )}
        {used > limit && (
          <p className="text-amber-900">
            {t(
              'You have {used} products and this plan has room for {limit}. You keep all of them and their files, but you cannot finish a new product until there is room again.',
              { used, limit },
            )}
          </p>
        )}
        <div className="flex flex-wrap items-start gap-3">
          <ActionForm action={confirmPlan} className="flex flex-col items-start gap-2" testId="confirm-plan">
            <Hidden
              values={{ organisation_id: organisationId, plan, period, nonce: randomUUID(), at: q.at, total: q.total }}
            />
            <Button>
              {q.timing === 'now'
                ? t('Pay and change plan')
                : t('Change plan on {date}', { date: formatDate(t.locale, q.periodEnd) })}
            </Button>
          </ActionForm>
          {back}
        </div>
      </div>
    </Section>
  );
}

export async function ProductPlans({
  organisation,
  query,
}: {
  organisation: Organisation;
  query: Record<string, string | string[] | undefined>;
}) {
  const [t, user] = await Promise.all([getT(), requireUser()]);
  const org = organisation.organisationId;
  const canBuy = hasRole(organisation.role, 'admin');
  const configured = billingConfigured();
  const [{ subscription: sub, payments }, allowance, credits] = await Promise.all([
    planOverview(org, user.id),
    productAllowance(org, user.id),
    getCreditSummary(org),
  ]);
  const date = (iso: string) => formatDate(t.locale, iso);
  const period: PlanInterval =
    first(query.period) === 'year' || (!query.period && sub?.period === 'year') ? 'year' : 'month';
  const wanted = PLANS.find((p) => p.key === first(query.plan) && p.key !== 'free')?.key as PaidPlanKey | undefined;
  const title = t('Plan and billing');

  if (wanted && sub && canBuy && configured) {
    return (
      <div className="flex flex-col gap-6">
        <PageTitle>{title}</PageTitle>
        <Review t={t} organisationId={org} userId={user.id} current={sub} plan={wanted} period={period} />
      </div>
    );
  }

  const notes: Record<string, [testId: string, text: string]> = {
    success: [
      'checkout-success',
      t('Thank you. Your plan starts as soon as Stripe confirms the payment, usually within a few seconds.'),
    ],
    cancelled: ['checkout-cancelled', t('Checkout cancelled. Nothing has been charged.')],
    now: ['plan-changed', t('Your plan has changed.')],
    renewal: ['plan-changed', t('Your plan change is planned. You can take it back until it happens.')],
    kept: ['plan-changed', t('You keep your present plan.')],
  };
  const note = notes[first(query.checkout) ?? first(query.changed) ?? ''];
  // Customers of the credit plans keep them until they cancel.
  const oldPlan = credits.subscription_status !== null;
  const staffPlan = !sub && allowance.plan !== 'free';
  const oldCredits = credits.allowance_available + credits.purchased_available > 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-5">
        <PageTitle description={t('You choose by the number of products. Every plan has the same features.')}>
          {title}
        </PageTitle>
        <p
          role="note"
          data-testid={configured ? 'test-mode' : 'billing-unavailable'}
          className={`${NOTE} bg-amber-100 text-amber-900`}
        >
          {configured
            ? t(
                'Test stage: payments use Stripe’s test environment. No real card is charged, and prices may change before launch.',
              )
            : t(
                'Payments are not available yet, so nothing can be bought here. The prices below are for the test stage and may change before launch.',
              )}
        </p>
        {note && (
          <p role="status" data-testid={note[0]} className={`${NOTE} bg-sage-100`}>
            {note[1]}
            {query.checkout === 'success' && !sub && <RefreshWhilePending />}
          </p>
        )}
      </div>

      <Section
        title={t('Your plan')}
        actions={
          sub && ['past_due', 'unpaid'].includes(sub.status) && <Badge tone="alert">{t('Payment failed')}</Badge>
        }
      >
        <div className="flex flex-col gap-5">
          <PlacesNote organisationId={org} userId={user.id} />
          {sub && (
            <div data-testid="subscription-state" className="flex max-w-[70ch] flex-col gap-2">
              <p className="font-semibold">
                {planLabel(t, sub.plan, sub.period)}: {priceText(t, sub.plan, sub.period)}
              </p>
              <p>
                {sub.cancels_at
                  ? t('Cancelled. You keep the plan until {date}.', { date: date(sub.cancels_at) })
                  : sub.next_plan && sub.next_period && sub.next_at
                    ? t('Changes to {plan} on {date}.', {
                        plan: planLabel(t, sub.next_plan, sub.next_period),
                        date: date(sub.next_at),
                      })
                    : t('Renews on {date}, until you cancel.', { date: date(sub.period_end) })}
              </p>
              {['past_due', 'unpaid'].includes(sub.status) && (
                <p className="text-red-800">
                  {t(
                    'The last payment did not go through. Update your card under “Manage subscription” to keep the plan.',
                  )}
                </p>
              )}
            </div>
          )}
          {sub?.pay_url && (
            <p className="max-w-[70ch] text-amber-900" data-testid="unpaid-change">
              {t('A change to your plan is waiting for its payment. Until then you keep your present plan.')}{' '}
              {canBuy && (
                <a className="font-semibold underline underline-offset-4" href={sub.pay_url}>
                  {t('Finish the payment')}
                </a>
              )}
            </p>
          )}
          {oldPlan && (
            <p className="max-w-[70ch] text-amber-900" data-testid="old-plan">
              {t(
                'You still have an earlier plan with monthly credits, which is no longer sold. To choose a new plan, first cancel it under “Manage subscription”.',
              )}
            </p>
          )}
          {staffPlan && (
            <p className="max-w-[70ch] text-muted">
              {t('PIF Studio set up this plan for you without payment. A plan you buy takes its place, for good.')}
            </p>
          )}
          {configured && canBuy && (sub || oldPlan) && (
            <div className="flex flex-wrap items-start gap-3">
              <ActionForm action={openBillingPortal} className="flex flex-col items-start gap-2" testId="portal">
                <Hidden values={{ organisation_id: org }} />
                <Button variant="secondary">{t('Manage subscription')}</Button>
              </ActionForm>
              {sub?.next_plan && (
                <ActionForm action={keepCurrentPlan} className="flex flex-col items-start gap-2" testId="keep-plan">
                  <Hidden values={{ organisation_id: org, nonce: randomUUID() }} />
                  <Button variant="secondary">{t('Keep my present plan')}</Button>
                </ActionForm>
              )}
            </div>
          )}
          {configured && canBuy && (sub || oldPlan) && (
            <p className="max-w-[70ch] text-muted">
              {t(
                '“Manage subscription” opens Stripe: change your card, see invoices or cancel. A cancelled plan runs to the end of the time you paid for.',
              )}
            </p>
          )}
          {!canBuy && <p className="text-muted">{t('Only owners and administrators can manage billing.')}</p>}
        </div>
      </Section>

      <Section
        id="plans"
        title={t('Plans')}
        description={t(
          'A product includes all its scents, up to {count}. It counts when you finish its first PIF or label, and never again for later changes or downloads.',
          { count: SCENTS_PER_PRODUCT },
        )}
      >
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <nav aria-label={t('Payment period')} className="flex rounded-[0.625rem] bg-[#e6e6eb] p-1 text-[0.9375rem]">
              {(['month', 'year'] as const).map((p) => (
                <Link
                  key={p}
                  href={`/dashboard/credits?period=${p}#plans`}
                  aria-current={p === period ? 'true' : undefined}
                  className="rounded-md px-4 py-1.5 font-medium text-muted aria-[current=true]:bg-surface aria-[current=true]:text-plum-900 aria-[current=true]:shadow-card"
                >
                  {p === 'month' ? t('Monthly') : t('Yearly')}
                </Link>
              ))}
            </nav>
            <p className="text-sm text-muted">{t('A year costs the same as 10 months.')}</p>
          </div>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {PLANS.map((p) => {
              const isCurrent = sub ? sub.plan === p.key && sub.period === period : allowance.plan === p.key;
              let action: ReactNode = null;
              if (!isCurrent && p.key !== 'free' && configured && canBuy && !oldPlan) {
                action = sub ? (
                  <form action="/dashboard/credits" method="get" data-testid={`change-${p.key}`}>
                    <Hidden values={{ plan: p.key, period }} />
                    <Button variant="secondary">{t('Change to {plan}', { plan: p.name })}</Button>
                  </form>
                ) : (
                  <ActionForm action={buyPlan} className="flex flex-col items-start gap-2" testId={`buy-${p.key}`}>
                    <Hidden values={{ organisation_id: org, plan: p.key, period, nonce: randomUUID() }} />
                    <Button>{t('Choose {plan}', { plan: p.name })}</Button>
                  </ActionForm>
                );
              }
              return (
                <li
                  key={p.key}
                  data-testid={`plan-${p.key}`}
                  className={`card flex flex-col ${isCurrent ? 'border-2 border-plum-700 bg-linear-to-b from-[#fbf8ff] to-[#f6f2fe]' : ''}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg">{p.key === 'free' ? t('Free') : p.name}</h3>
                    {isCurrent && (
                      <span className="rounded-full bg-plum-700 px-2.5 py-0.5 text-[0.8125rem] font-medium text-white">
                        {t('Your plan')}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
                    <span className="text-[2.25rem] leading-tight font-semibold tracking-tight text-plum-900">
                      {formatPrice(planAmount(p, period), t.locale)}
                    </span>{' '}
                    <span className="text-muted">{period === 'year' ? t('a year') : t('a month')}</span>
                  </p>
                  <p className="mb-5 text-muted">
                    {p.key === 'free'
                      ? t('{count} PIFs and {count} labels in total', { count: p.products })
                      : t('{count} products at one time', { count: p.products })}
                  </p>
                  {action && <div className="mt-auto">{action}</div>}
                </li>
              );
            })}
          </ul>
          <p className="max-w-[70ch] text-muted">
            {t(
              'Plans renew until you cancel. More products start at once and you pay the difference. Fewer products, or changing from yearly to monthly, start when the time you paid for ends. Finished files can always be downloaded, with or without a plan.',
            )}
          </p>
        </div>
      </Section>

      {oldCredits && (
        <Section title={t('Your credits')} description={t('Credits are no longer sold. The ones you have stay yours.')}>
          <CreditSummaryCard organisationId={org} bare />
        </Section>
      )}

      {payments && (
        <Section title={t('Payments')}>
          {payments.length === 0 ? (
            <p className="text-muted">{t('No payments yet.')}</p>
          ) : (
            <Table data-testid="plan-payments">
              <thead>
                <tr>
                  <Th>{t('Date')}</Th>
                  <Th>{t('Plan')}</Th>
                  <Th>{t('Amount')}</Th>
                  <Th>{t('Status')}</Th>
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id}>
                    <Td>{date(p.paid_at)}</Td>
                    <Td>{p.plan && p.period ? planLabel(t, p.plan, p.period) : t('Other')}</Td>
                    <Td>{formatMoney(t.locale, p.amount)}</Td>
                    <Td>
                      {p.disputed
                        ? t('Disputed')
                        : p.refunded > 0
                          ? t('{amount} refunded', { amount: formatMoney(t.locale, p.refunded) })
                          : t('Paid')}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>
      )}
    </div>
  );
}
