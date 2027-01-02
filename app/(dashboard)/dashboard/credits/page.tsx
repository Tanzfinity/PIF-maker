import { Suspense, type ReactNode } from 'react';
import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { RefreshWhilePending } from '@/components/billing/refresh-while-pending';
import { ActionForm } from '@/components/forms/action-form';
import { formatDateTime, formatMoney } from '@/components/dashboard/format';
import { Section } from '@/components/dashboard/section';
import { ButtonLink } from '@/components/ui/button-link';
import { Badge, Button, PageTitle, type BadgeTone } from '@/components/ui/form';
import { Table, Td, Th } from '@/components/ui/table';
import { hasRole } from '@/lib/auth/session';
import { serviceClient } from '@/lib/database/service';
import { userClient } from '@/lib/database/server';
import { getCreditSummary } from '@/lib/credits';
import { planText } from '@/lib/i18n/pinned-strings';
import { getT } from '@/lib/i18n/server';
import { billingConfigured } from '@/lib/payments/checkout';
import { loadPricing, planLabel, type PriceEntry, type ProductKey } from '@/lib/payments/pricing';
import { selectedOrganisation } from '@/lib/pif/context';
import { planChangesEnabled } from '@/lib/payments/plan-changes';
import type { PlanRequestRow } from '@/lib/payments/plan-change-view';
import { openBillingPortal, requestPlanChange, startCheckout, withdrawPlanChange } from '../_actions/billing';
import { productPlansOn } from '@/lib/plans/billing';
import { PlanChangeSection } from './plan-section';
import { ProductPlans } from './product-plans';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Billing & Credits') };
}

const LEDGER_LABELS: Record<string, string> = {
  /* i18n */
  subscription_allocation: 'Monthly credits added',
  subscription_expiry: 'Unused monthly credits expired',
  purchase_allocation: 'Credits purchased',
  reservation: 'Credit held for a PIF generation',
  release: 'Held credit returned',
  pif_generation: 'Credit used for a PIF',
  refund: 'Credits removed after a refund',
  admin_adjustment: 'Adjustment by PIF Studio',
  dispute_hold: 'Credits on hold (payment dispute)',
  dispute_release: 'Credits released from hold',
  signup_grant: 'Free signup credits added',
  grant_expiry: 'Unused signup credits expired',
};

const SOURCE_LABELS: Record<string, string> = {
  /* i18n */
  subscription: 'Included',
  purchased: 'Purchased',
  signup: 'Free signup',
};

const PAYMENT_LABELS: Record<string, string> = {
  /* i18n */
  pending: 'Pending',
  paid: 'Paid',
  failed: 'Failed',
  refunded: 'Refunded',
  partially_refunded: 'Partly refunded',
  disputed: 'Disputed',
};
const PAYMENT_TONES: Record<string, BadgeTone> = {
  pending: 'warning',
  paid: 'info',
  failed: 'alert',
  disputed: 'alert',
};

// Display labels for the stored Stripe subscription status (no new states).
const SUBSCRIPTION_STATUS: Record<string, string> = {
  /* i18n */
  active: 'Active',
  trialing: 'Active',
  past_due: 'Payment failed',
  unpaid: 'Unpaid',
  incomplete: 'Incomplete',
  paused: 'Paused',
};

const NOTE = 'max-w-[90ch] rounded-lg px-4 py-3';
// Tables sit on the canvas here, so the first column lines up with the headings.
const OPEN_TABLE = '[&_td:first-child]:pl-0! [&_th:first-child]:pl-0!';

/** One plan or credit pack: what it is, its price and (when it can be bought) the button. */
function OfferRow({
  testId,
  name,
  detail,
  price,
  children,
}: {
  testId: string;
  name: string;
  detail?: string;
  price: string;
  children?: ReactNode;
}) {
  return (
    <li
      data-testid={testId}
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line py-3.5"
    >
      <div className="min-w-0 flex-1 basis-40">
        <p className="font-semibold text-plum-900">{name}</p>
        {detail && <p className="text-muted">{detail}</p>}
      </div>
      <p className="font-semibold text-plum-900 tabular-nums">{price}</p>
      {children}
    </li>
  );
}

function BuyButton({ entry, organisationId, label }: { entry: PriceEntry; organisationId: string; label: string }) {
  return (
    <ActionForm action={startCheckout} className="flex flex-col items-end gap-2" testId={`buy-${entry.key}`}>
      <input type="hidden" name="organisation_id" value={organisationId} />
      <input type="hidden" name="product_key" value={entry.key} />
      <input type="hidden" name="nonce" value={randomUUID()} />
      <Button variant="secondary">{label}</Button>
    </ActionForm>
  );
}

export default async function CreditsPage({ searchParams }: PageProps<'/dashboard/credits'>) {
  const query = await searchParams;
  const { checkout } = query;
  const [{ selected }, t] = await Promise.all([selectedOrganisation(), getT()]);
  const money = (amountMinor: number) => formatMoney(t.locale, amountMinor);
  const prices = loadPricing();

  if (!selected) {
    return (
      <div className="flex flex-col items-start gap-6">
        <PageTitle
          description={t('You belong to more than one organisation. Choose the one you are working for first.')}
        >
          {t('Billing & Credits')}
        </PageTitle>
        <ButtonLink href="/dashboard/organisation">{t('Choose organisation')}</ButtonLink>
      </div>
    );
  }

  // Where the plans by number of products are on sale, they replace the credit plans and packs.
  if (await productPlansOn()) return <ProductPlans organisation={selected} query={query} />;

  const orgId = selected.organisationId;
  const canBuy = hasRole(selected.role, 'admin');
  const configured = billingConfigured();
  const summary = await getCreditSummary(orgId);
  const db = await userClient();
  const [{ data: ledger }, { data: payments }, { data: current }] = await Promise.all([
    db
      .from('credit_transactions')
      .select('id, type, source, quantity, created_at, reason')
      .eq('organisation_id', orgId)
      .order('created_at', { ascending: false })
      .limit(50),
    // Payments are visible to owners and administrators only (RLS).
    db
      .from('payments')
      .select(
        'id, kind, status, amount_total_minor, amount_refunded_minor, currency, credits_granted, created_at, paid_at, credit_product_id, period_start, period_end',
      )
      .eq('organisation_id', orgId)
      .order('created_at', { ascending: false })
      .limit(50),
    // The current plan (members may read their organisation's subscriptions; RLS).
    db
      .from('subscriptions')
      .select('id, credit_product_id, credits_per_period, current_period_end')
      .eq('organisation_id', orgId)
      .not('status', 'in', '(canceled,incomplete_expired)')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  const productNames = new Map<string, string>();
  const { data: products } = await db
    .from('credit_products')
    .select('id, key, kind, credits, amount_minor, interval, active, sellable');
  for (const p of products ?? []) productNames.set(p.id as string, p.key as string);
  // Stage 7.3a/7.3b: only products that are active and sellable are shown for purchase, with the price
  // and credits of the database row (the authoritative catalogue). This is a display filter, not a
  // control: checkout and record_checkout_session refuse anything else. If the catalogue cannot be
  // read, nothing is offered. A product is shown only when the application also knows its key.
  type Offer = { key: ProductKey; credits: number; amountMinor: number; entry: PriceEntry };
  const offers: Offer[] = [];
  for (const row of products ?? []) {
    const entry = prices.find((e) => e.key === row.key);
    if (!row.active || !row.sellable || !entry || entry.kind !== row.kind) continue;
    offers.push({ key: entry.key, credits: row.credits as number, amountMinor: row.amount_minor as number, entry });
  }
  offers.sort((a, b) => a.amountMinor - b.amountMinor);
  const plans = offers.filter((o) => o.entry.kind === 'subscription' && o.entry.interval === 'month');
  const packs = offers.filter((o) => o.entry.kind === 'credit_pack');
  const creditPack = (credits: number) => t.n(credits, '{count} PIF credit', '{count} PIF credits');
  const describe = (key: string | undefined) => {
    const row = (products ?? []).find((p) => p.key === key);
    if (!row) return t('Payment');
    return row.kind === 'subscription'
      ? t('{plan} subscription', { plan: planText(t, planLabel(key)) })
      : creditPack(row.credits as number);
  };
  const subscribed = summary.subscription_status !== null;
  const currentKey = current ? productNames.get(current.credit_product_id as string) : undefined;

  // Stage 7.4b (§6.5, §12): plan-change controls only when the `plan_changes` switch is on (read
  // through the read-only service function) and for owners and administrators. When the switch is
  // off nothing is read or rendered; the current plan above comes from `subscriptions` only.
  const planChangesOn = canBuy && subscribed && current ? await planChangesEnabled(serviceClient()) : false;
  let planRequests: PlanRequestRow[] = [];
  if (planChangesOn && current) {
    const { data } = await db
      .from('plan_change_requests')
      .select(
        'id, status, status_reason, from_product_id, to_product_id, effective_at, cutoff_at, requested_at, status_changed_at, applied_at, stripe_schedule_id, stripe_released_at',
      )
      .eq('organisation_id', orgId)
      .eq('subscription_id', current.id as string)
      .order('requested_at', { ascending: false })
      .limit(10);
    planRequests = (data ?? []) as PlanRequestRow[];
  }

  const status = summary.subscription_status ?? '';
  const buyable = (o: Offer) => configured && canBuy && Boolean(o.entry.stripePriceId);

  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-col gap-5">
        <PageTitle
          description={t(
            'Included monthly credits are used first, then purchased credits. Preparing a PIF and downloading existing PIFs never cost a credit.',
          )}
        >
          {t('Billing & Credits')}
        </PageTitle>

        {configured ? (
          <p role="note" data-testid="test-mode" className={`${NOTE} bg-amber-100 text-amber-900`}>
            {t(
              'Test stage: payments use Stripe’s test environment. No real card is charged, and prices may change before launch.',
            )}
          </p>
        ) : (
          <p role="note" data-testid="billing-unavailable" className={`${NOTE} bg-amber-100 text-amber-900`}>
            {t(
              'Payments are not available yet, so nothing can be bought here. The prices below are for the test stage and may change before launch.',
            )}
          </p>
        )}
        {checkout === 'success' && (
          <p role="status" data-testid="checkout-success" className={`${NOTE} bg-sage-100`}>
            {t(
              'Thank you. Your balance updates here as soon as Stripe confirms the payment, usually within a few seconds.',
            )}
            <RefreshWhilePending />
          </p>
        )}
        {checkout === 'cancelled' && (
          <p role="status" data-testid="checkout-cancelled" className={`${NOTE} bg-lavender-100`}>
            {t('Checkout cancelled. Nothing has been charged.')}
          </p>
        )}
      </div>

      <Section title={t('Your balance')} className="rounded-2xl bg-lavender-100 p-6">
        <Suspense fallback={<div className="h-16" />}>
          <CreditSummaryCard organisationId={orgId} bare />
        </Suspense>
      </Section>

      <div className="grid gap-x-14 gap-y-10 xl:grid-cols-2">
        <Section
          id="plan"
          title={subscribed ? t('{plan} plan', { plan: planText(t, planLabel(currentKey)) }) : t('Plans')}
          actions={
            subscribed && (
              <Badge tone={status === 'past_due' ? 'alert' : summary.cancel_at_period_end ? 'warning' : 'info'}>
                {summary.cancel_at_period_end
                  ? t('Ends at period end')
                  : t(SUBSCRIPTION_STATUS[status] ?? status.replaceAll('_', ' '))}
              </Badge>
            )
          }
          description={
            subscribed
              ? undefined
              : t(
                  'Every plan has the same features. Plans differ only in the number of PIF credits added each month. Unused monthly credits expire at the end of each month. Plans renew monthly until you cancel, and then end with the paid period. Annual billing is not offered.',
                )
          }
        >
          {subscribed ? (
            <div className="flex flex-col gap-5">
              <div className="flex max-w-[70ch] flex-col gap-2" data-testid="subscription-state">
                {current && (
                  <p>
                    {t.n(
                      current.credits_per_period as number,
                      '{count} PIF credit is added each month.',
                      '{count} PIF credits are added each month.',
                    )}
                  </p>
                )}
                <p>
                  {summary.cancel_at_period_end
                    ? t('The subscription is cancelled and ends at the end of the current period.')
                    : t('The subscription renews automatically.')}
                </p>
                {status === 'past_due' && (
                  <p className="text-red-800">
                    {t(
                      'The last payment failed: update your card under “Manage subscription”. No new monthly credits are added until it is paid.',
                    )}
                  </p>
                )}
              </div>
              {configured && canBuy && (
                <ActionForm action={openBillingPortal} className="flex flex-col items-start gap-2" testId="portal">
                  <input type="hidden" name="organisation_id" value={orgId} />
                  <Button variant="secondary">{t('Manage subscription')}</Button>
                </ActionForm>
              )}
              {subscribed && planChangesOn ? (
                <PlanChangeSection
                  organisationId={orgId}
                  currentKey={currentKey}
                  currentPeriodEnd={(current?.current_period_end as string | null) ?? null}
                  status={summary.subscription_status}
                  cancelAtPeriodEnd={summary.cancel_at_period_end === true}
                  requests={planRequests}
                  productKeys={productNames}
                  options={plans.map((p) => ({ key: p.key, credits: p.credits, amountMinor: p.amountMinor }))}
                  requestAction={requestPlanChange}
                  withdrawAction={withdrawPlanChange}
                />
              ) : null}
            </div>
          ) : (
            <>
              <ul className="border-t border-line-strong">
                <OfferRow
                  testId="plan-free"
                  name={t('Free account')}
                  detail={t('No credits are included. Buy credit packs when you need them.')}
                  price={money(0)}
                />
                {plans.map((p) => (
                  <OfferRow
                    key={p.key}
                    testId={`plan-${p.key}`}
                    name={planText(t, planLabel(p.key))}
                    detail={t('{count} PIF credits every month', { count: p.credits })}
                    price={t('{price} a month', { price: money(p.amountMinor) })}
                  >
                    {buyable(p) && (
                      <BuyButton
                        entry={p.entry}
                        organisationId={orgId}
                        label={t('Subscribe to {plan}', { plan: planText(t, planLabel(p.key)) })}
                      />
                    )}
                  </OfferRow>
                ))}
              </ul>
              {plans.length === 0 && (
                <p className="mt-4 text-muted" data-testid="no-plans-offered">
                  {t('No subscription plans are available to buy at the moment.')}
                </p>
              )}
            </>
          )}
        </Section>

        <Section
          id="packs"
          title={t('Buy credits')}
          description={t(
            'No subscription needed. One credit generates one new major version of a final PIF. Purchased credits do not expire while your account is active and stay yours if a subscription ends.',
          )}
        >
          {packs.length === 0 ? (
            <p className="text-muted" data-testid="no-packs-offered">
              {t('No credit packs are available to buy at the moment.')}
            </p>
          ) : (
            <ul className="border-t border-line-strong" data-testid="credit-packs">
              {packs.map((p) => (
                <OfferRow
                  key={p.key}
                  testId={`pack-${p.key}`}
                  name={creditPack(p.credits)}
                  price={money(p.amountMinor)}
                >
                  {buyable(p) && <BuyButton entry={p.entry} organisationId={orgId} label={t('Buy')} />}
                </OfferRow>
              ))}
            </ul>
          )}
          {!canBuy && <p className="mt-4 text-sm text-muted">{t('Only owners and administrators can buy credits.')}</p>}
        </Section>

        <Section title={t('Payments')} id="payments">
          {!canBuy ? (
            <p className="text-muted">{t('Only owners and administrators can see payments.')}</p>
          ) : (payments ?? []).length === 0 ? (
            <p className="text-muted">{t('No payments yet.')}</p>
          ) : (
            <Table flush className={OPEN_TABLE} data-testid="payments" label={t('Payments')}>
              <thead>
                <tr>
                  <Th>{t('Item')}</Th>
                  <Th>{t('Amount')}</Th>
                  <Th>{t('Status')}</Th>
                </tr>
              </thead>
              <tbody>
                {(payments ?? []).map((p) => (
                  <tr key={p.id as string}>
                    <Td>
                      <span className="block font-semibold text-plum-900">
                        {describe(productNames.get(p.credit_product_id as string))}
                      </span>
                      <span className="text-muted">
                        {formatDateTime(t.locale, (p.paid_at ?? p.created_at) as string)}
                      </span>
                    </Td>
                    <Td>
                      {money(p.amount_total_minor as number)}
                      {(p.amount_refunded_minor as number) > 0 && (
                        <span className="block text-muted">
                          {t('{amount} refunded', { amount: money(p.amount_refunded_minor as number) })}
                        </span>
                      )}
                    </Td>
                    <Td>
                      <Badge tone={PAYMENT_TONES[p.status as string]}>
                        {t(PAYMENT_LABELS[p.status as string] ?? (p.status as string))}
                      </Badge>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>

        <Section title={t('Credit movements')} id="credit-history">
          {(ledger ?? []).length === 0 ? (
            <p className="text-muted">{t('No credit activity yet.')}</p>
          ) : (
            <Table flush className={OPEN_TABLE} data-testid="ledger" label={t('Credit movements')}>
              <thead>
                <tr>
                  <Th>{t('Activity')}</Th>
                  <Th>{t('Type')}</Th>
                  <Th className="text-right">{t('Credits')}</Th>
                </tr>
              </thead>
              <tbody>
                {(ledger ?? []).map((row) => (
                  <tr key={row.id as string}>
                    <Td>
                      <span className="block font-semibold text-plum-900">
                        {t(LEDGER_LABELS[row.type as string] ?? (row.type as string))}
                      </span>
                      <span className="text-muted">{formatDateTime(t.locale, row.created_at as string)}</span>
                    </Td>
                    <Td className="text-muted">{t(SOURCE_LABELS[row.source as string] ?? 'Purchased')}</Td>
                    <Td className="text-right tabular-nums">
                      {(row.quantity as number) > 0 ? `+${row.quantity}` : String(row.quantity)}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>
      </div>
    </div>
  );
}
