import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { RefreshWhilePending } from '@/components/billing/refresh-while-pending';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, PageTitle } from '@/components/ui/form';
import { TabLinks } from '@/components/ui/tabs';
import { Table, Td, Th } from '@/components/ui/table';
import { hasRole } from '@/lib/auth/session';
import { serviceClient } from '@/lib/database/service';
import { userClient } from '@/lib/database/server';
import { getCreditSummary } from '@/lib/credits';
import { billingConfigured } from '@/lib/payments/checkout';
import { formatGBP, loadPricing, planLabel, type PriceEntry, type ProductKey } from '@/lib/payments/pricing';
import { selectedOrganisation } from '@/lib/pif/context';
import { planChangesEnabled } from '@/lib/payments/plan-changes';
import type { PlanRequestRow } from '@/lib/payments/plan-change-view';
import { openBillingPortal, requestPlanChange, startCheckout, withdrawPlanChange } from '../_actions/billing';
import { PlanChangeSection } from './plan-section';

export const metadata: Metadata = { title: 'Billing & Credits' };

const LEDGER_LABELS: Record<string, string> = {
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
  subscription: 'Included',
  purchased: 'Purchased',
  signup: 'Free signup',
};

const PAYMENT_STATUS: Record<string, { label: string; tone: 'neutral' | 'info' | 'warning' | 'alert' }> = {
  pending: { label: 'Pending', tone: 'warning' },
  paid: { label: 'Paid', tone: 'info' },
  failed: { label: 'Failed', tone: 'alert' },
  refunded: { label: 'Refunded', tone: 'neutral' },
  partially_refunded: { label: 'Partly refunded', tone: 'neutral' },
  disputed: { label: 'Disputed', tone: 'alert' },
};

// Display labels for the stored Stripe subscription status (no new states).
const SUBSCRIPTION_STATUS: Record<string, string> = {
  active: 'Active',
  trialing: 'Active',
  past_due: 'Payment failed',
  unpaid: 'Unpaid',
  incomplete: 'Incomplete',
  paused: 'Paused',
};

const day = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(new Date(iso))
    : '—';

const dateTime = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/London' }).format(
    new Date(iso),
  );

function BuyButton({ entry, organisationId, label }: { entry: PriceEntry; organisationId: string; label: string }) {
  return (
    <ActionForm action={startCheckout} className="flex flex-col gap-2" testId={`buy-${entry.key}`}>
      <input type="hidden" name="organisation_id" value={organisationId} />
      <input type="hidden" name="product_key" value={entry.key} />
      <input type="hidden" name="nonce" value={randomUUID()} />
      <Button variant="secondary">{label}</Button>
    </ActionForm>
  );
}

export default async function CreditsPage({ searchParams }: PageProps<'/dashboard/credits'>) {
  const { checkout } = await searchParams;
  const { selected } = await selectedOrganisation();
  const prices = loadPricing();

  if (!selected) {
    return (
      <div className="flex max-w-4xl flex-col gap-6">
        <PageTitle>Billing &amp; Credits</PageTitle>
        <Card>
          <p className="text-sm">
            You belong to more than one organisation.{' '}
            <Link className="underline" href="/dashboard/organisation">
              Choose the organisation you are working for
            </Link>{' '}
            first.
          </p>
        </Card>
      </div>
    );
  }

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
  const describe = (key: string | undefined) => {
    const row = (products ?? []).find((p) => p.key === key);
    if (!row) return 'Payment';
    return row.kind === 'subscription'
      ? `${planLabel(key)} subscription`
      : `${row.credits} PIF credit${(row.credits as number) > 1 ? 's' : ''}`;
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

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageTitle description="Manage your subscription, credits and billing history. Included monthly credits are used first, then purchased credits. Downloads of existing PIFs are always free.">
        Billing &amp; Credits
      </PageTitle>
      <TabLinks
        label="Sections on this page"
        items={[
          { label: 'Plan & usage', href: '#plan' },
          { label: 'Payment history', href: '#payments' },
          { label: 'Credit history', href: '#credit-history' },
        ]}
      />

      {configured ? (
        <p
          role="note"
          data-testid="test-mode"
          className="rounded-md border border-amber-700/30 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          Test mode: payments use Stripe&rsquo;s test environment. No real card is charged.
        </p>
      ) : (
        <p
          role="note"
          data-testid="billing-unavailable"
          className="rounded-md border border-line bg-canvas px-3 py-2 text-sm text-muted"
        >
          Payments are not available yet. Your records and documents are not affected.
        </p>
      )}

      {checkout === 'success' && (
        <p
          role="status"
          data-testid="checkout-success"
          className="rounded-md border border-sage bg-plum-50 px-3 py-2 text-sm"
        >
          Thank you. Your balance updates here as soon as Stripe confirms the payment, usually within a few seconds.
          <RefreshWhilePending />
        </p>
      )}
      {checkout === 'cancelled' && (
        <p
          role="status"
          data-testid="checkout-cancelled"
          className="rounded-md border border-line bg-canvas px-3 py-2 text-sm"
        >
          Checkout cancelled. Nothing has been charged.
        </p>
      )}

      <div id="plan" className="grid scroll-mt-6 gap-6 lg:grid-cols-2">
        <Card
          title="Current plan"
          actions={
            subscribed ? (
              <Badge
                tone={
                  summary.subscription_status === 'past_due'
                    ? 'alert'
                    : summary.cancel_at_period_end
                      ? 'warning'
                      : 'info'
                }
              >
                {summary.cancel_at_period_end
                  ? 'Ends at period end'
                  : (SUBSCRIPTION_STATUS[summary.subscription_status ?? ''] ??
                    String(summary.subscription_status).replaceAll('_', ' '))}
              </Badge>
            ) : (
              <Badge>No subscription</Badge>
            )
          }
        >
          <p className="font-semibold tracking-tight text-2xl text-plum-900">
            {subscribed ? `${planLabel(currentKey)} plan` : 'Free account'}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
            <div>
              <dt className="text-xs text-muted">Included credits each month</dt>
              <dd className="mt-0.5">{subscribed && current ? (current.credits_per_period as number) : 0}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">{summary.cancel_at_period_end ? 'Ends on' : 'Renews on'}</dt>
              <dd className="mt-0.5">
                {subscribed
                  ? day(summary.cancel_at_period_end ? summary.subscription_period_end : summary.next_billing_date)
                  : '—'}
              </dd>
            </div>
          </dl>
        </Card>
        <Card title="Credits">
          <Suspense fallback={<div className="h-24" />}>
            <CreditSummaryCard organisationId={orgId} bare />
          </Suspense>
        </Card>
      </div>

      <Card
        title={subscribed ? 'Subscription' : 'Subscription plans'}
        actions={
          configured && canBuy && subscribed ? (
            <ActionForm action={openBillingPortal} className="flex flex-col gap-2" testId="portal">
              <input type="hidden" name="organisation_id" value={orgId} />
              <Button variant="secondary">Manage subscription</Button>
            </ActionForm>
          ) : null
        }
      >
        {subscribed ? (
          <p className="text-sm" data-testid="subscription-state">
            {planLabel(currentKey)} plan
            {current ? ` (${current.credits_per_period as number} PIF credits each month)` : ''},{' '}
            {summary.cancel_at_period_end
              ? 'cancelled: it ends at the end of the current period'
              : 'renews automatically'}
            .
            {summary.subscription_status === 'past_due' &&
              ' The last payment failed: update your card under “Manage subscription”. No new monthly credits are added until it is paid.'}
          </p>
        ) : null}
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
        {subscribed ? null : (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted">
              Every plan has the same features. Plans differ only in the number of PIF credits added each month. Unused
              monthly credits expire at the end of each month. Plans renew monthly until you cancel; cancelling takes
              effect at the end of the paid period. Annual billing is not offered.
            </p>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="flex flex-col gap-2 rounded-md border border-line p-4" data-testid="plan-free">
                <p className="font-medium">Free · {formatGBP(0)}</p>
                <p className="text-sm text-muted">
                  No subscription and no monthly credits. Buy credit packs whenever you need them. New verified accounts
                  receive 3 one-time signup credits, valid for 12 months, when the signup offer is active; any you have
                  are shown in your balance above.
                </p>
              </div>
              {plans.map((p) => (
                <div
                  key={p.key}
                  className="flex flex-col gap-2 rounded-md border border-line p-4"
                  data-testid={`plan-${p.key}`}
                >
                  <p className="font-medium">
                    {planLabel(p.key)} · {formatGBP(p.amountMinor)}/month
                  </p>
                  <p className="text-sm text-muted">{p.credits} PIF credits every month.</p>
                  {configured && canBuy && p.entry.stripePriceId && (
                    <BuyButton entry={p.entry} organisationId={orgId} label={`Subscribe to ${planLabel(p.key)}`} />
                  )}
                </div>
              ))}
            </div>
            {plans.length === 0 && (
              <p className="text-sm text-muted" data-testid="no-plans-offered">
                No subscription plans are available to buy at the moment.
              </p>
            )}
          </div>
        )}
      </Card>

      <Card title="Buy PIF credits">
        <p className="mb-4 text-sm text-muted">
          No subscription needed. One credit generates one new major version of a final PIF. Purchased credits do not
          expire while your account is active and stay yours if a subscription ends.
        </p>
        {packs.length === 0 && (
          <p className="text-sm text-muted" data-testid="no-packs-offered">
            No credit packs are available to buy at the moment.
          </p>
        )}
        <ul className="grid gap-3 sm:grid-cols-2">
          {packs.map((p) => (
            <li key={p.key} className="flex items-center justify-between gap-4 rounded-md border border-line p-3">
              <span>
                {p.credits} PIF credit{p.credits > 1 ? 's' : ''} ·{' '}
                <span className="font-medium">{formatGBP(p.amountMinor)}</span>
              </span>
              {configured && canBuy && p.entry.stripePriceId && (
                <BuyButton entry={p.entry} organisationId={orgId} label="Buy" />
              )}
            </li>
          ))}
        </ul>
        {!canBuy && <p className="mt-3 text-xs text-muted">Only owners and administrators can buy credits.</p>}
      </Card>

      <Card title="Payment history" id="payments" className="scroll-mt-6">
        {canBuy ? (
          (payments ?? []).length === 0 ? (
            <p className="text-sm text-muted">No payments yet.</p>
          ) : (
            <Table data-testid="payments" label="Payment history">
              <thead>
                <tr>
                  <Th>Date</Th>
                  <Th>Item</Th>
                  <Th>Amount</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {(payments ?? []).map((p) => {
                  const st = PAYMENT_STATUS[p.status as string] ?? {
                    label: p.status as string,
                    tone: 'neutral' as const,
                  };
                  return (
                    <tr key={p.id as string}>
                      <Td className="whitespace-nowrap">{dateTime((p.paid_at ?? p.created_at) as string)}</Td>
                      <Td>{describe(productNames.get(p.credit_product_id as string))}</Td>
                      <Td className="whitespace-nowrap">
                        {formatGBP(p.amount_total_minor as number)}
                        {(p.amount_refunded_minor as number) > 0 &&
                          ` (${formatGBP(p.amount_refunded_minor as number)} refunded)`}
                      </Td>
                      <Td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )
        ) : (
          <p className="text-sm text-muted">Only owners and administrators can see payments.</p>
        )}
      </Card>

      <Card title="Credit history" id="credit-history" className="scroll-mt-6">
        {(ledger ?? []).length === 0 ? (
          <p className="text-sm text-muted">No credit activity yet.</p>
        ) : (
          <Table data-testid="ledger" label="Credit history">
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>Activity</Th>
                <Th>Credits</Th>
                <Th>Type</Th>
              </tr>
            </thead>
            <tbody>
              {(ledger ?? []).map((t) => (
                <tr key={t.id as string}>
                  <Td className="whitespace-nowrap">{dateTime(t.created_at as string)}</Td>
                  <Td>{LEDGER_LABELS[t.type as string] ?? (t.type as string)}</Td>
                  <Td className="tabular-nums">{(t.quantity as number) > 0 ? `+${t.quantity}` : String(t.quantity)}</Td>
                  <Td className="text-muted">{SOURCE_LABELS[t.source as string] ?? 'Purchased'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
