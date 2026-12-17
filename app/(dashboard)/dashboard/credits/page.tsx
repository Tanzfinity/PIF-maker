import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { CreditSummaryCard } from '@/components/dashboard/credit-summary';
import { RefreshWhilePending } from '@/components/billing/refresh-while-pending';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, PageTitle } from '@/components/ui/form';
import { hasRole } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { getCreditSummary } from '@/lib/credits';
import { billingConfigured } from '@/lib/payments/checkout';
import { formatGBP, loadPricing, type PriceEntry } from '@/lib/payments/pricing';
import { selectedOrganisation } from '@/lib/pif/context';
import { openBillingPortal, startCheckout } from '../_actions/billing';

export const metadata: Metadata = { title: 'Credits and Subscription' };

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
        <PageTitle>Credits and Subscription</PageTitle>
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
  const [{ data: ledger }, { data: payments }] = await Promise.all([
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
  ]);
  const productNames = new Map<string, string>();
  const { data: products } = await db.from('credit_products').select('id, key, active, sellable');
  for (const p of products ?? []) productNames.set(p.id as string, p.key as string);
  // Stage 7.3a: only products that are active and sellable are shown for purchase. This is a display
  // filter, not a control: checkout and record_checkout_session refuse anything else. If the catalogue
  // cannot be read, nothing is offered.
  const offered = new Set((products ?? []).filter((p) => p.active && p.sellable).map((p) => p.key as string));
  const plans = prices.filter((p) => p.kind === 'subscription' && offered.has(p.key));
  const packs = prices.filter((p) => p.kind === 'credit_pack' && offered.has(p.key));
  const describe = (key: string | undefined) => {
    const e = prices.find((p) => p.key === key);
    if (!e) return 'Payment';
    return e.kind === 'subscription'
      ? `${e.interval === 'year' ? 'Annual' : 'Monthly'} subscription`
      : `${e.credits} PIF credit${e.credits > 1 ? 's' : ''}`;
  };
  const subscribed = summary.subscription_status !== null;

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageTitle description="Included monthly credits are used first, then purchased credits. Downloads of existing PIFs are always free.">
        Credits and Subscription
      </PageTitle>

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
          className="rounded-md border border-ink/10 bg-paper px-3 py-2 text-sm text-ink/70"
        >
          Payments are not available yet. Your records and documents are not affected.
        </p>
      )}

      {checkout === 'success' && (
        <p
          role="status"
          data-testid="checkout-success"
          className="rounded-md border border-moss/40 bg-sage px-3 py-2 text-sm"
        >
          Thank you. Your balance updates here as soon as Stripe confirms the payment, usually within a few seconds.
          <RefreshWhilePending />
        </p>
      )}
      {checkout === 'cancelled' && (
        <p
          role="status"
          data-testid="checkout-cancelled"
          className="rounded-md border border-ink/10 bg-paper px-3 py-2 text-sm"
        >
          Checkout cancelled. Nothing has been charged.
        </p>
      )}

      <Suspense fallback={<div className="h-24 rounded-lg border border-ink/10 bg-white" />}>
        <CreditSummaryCard organisationId={orgId} />
      </Suspense>

      <Card
        title="Subscription"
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
            {summary.interval === 'year' ? 'Annual' : 'Monthly'} plan,{' '}
            {summary.cancel_at_period_end
              ? 'cancelled: it ends at the end of the current period'
              : 'renews automatically'}
            .
            {summary.subscription_status === 'past_due' &&
              ' The last payment failed: update your card under “Manage subscription”. No new monthly credits are added until it is paid.'}
          </p>
        ) : plans.length === 0 ? (
          <p className="text-sm text-ink/70" data-testid="no-plans-offered">
            No subscription plans are available to buy at the moment.
          </p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {plans.map((p) => (
              <div key={p.key} className="flex flex-col gap-2 rounded-md border border-ink/10 p-4">
                <p className="font-medium">
                  {p.interval === 'year' ? 'Annual' : 'Monthly'} plan · {formatGBP(p.amountMinor)}/{p.interval}
                </p>
                <p className="text-sm text-ink/70">
                  5 PIF credits every month{p.interval === 'year' ? ' (60 over the year, added monthly)' : ''}. Unused
                  monthly credits expire at the end of each month. Renews automatically until you cancel; cancelling
                  takes effect at the end of the paid period.
                </p>
                {configured && canBuy && p.stripePriceId && (
                  <BuyButton
                    entry={p}
                    organisationId={orgId}
                    label={`Subscribe ${p.interval === 'year' ? 'annually' : 'monthly'}`}
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="Buy PIF credits">
        <p className="mb-4 text-sm text-ink/70">
          No subscription needed. One credit generates one new major version of a final PIF. Purchased credits do not
          expire while your account is active and stay yours if a subscription ends.
        </p>
        {packs.length === 0 && (
          <p className="text-sm text-ink/70" data-testid="no-packs-offered">
            No credit packs are available to buy at the moment.
          </p>
        )}
        <ul className="grid gap-3 sm:grid-cols-2">
          {packs.map((p) => (
            <li key={p.key} className="flex items-center justify-between gap-4 rounded-md border border-ink/10 p-3">
              <span>
                {p.credits} PIF credit{p.credits > 1 ? 's' : ''} ·{' '}
                <span className="font-medium">{formatGBP(p.amountMinor)}</span>
              </span>
              {configured && canBuy && p.stripePriceId && <BuyButton entry={p} organisationId={orgId} label="Buy" />}
            </li>
          ))}
        </ul>
        {!canBuy && <p className="mt-3 text-xs text-ink/60">Only owners and administrators can buy credits.</p>}
      </Card>

      <Card title="Payments">
        {canBuy ? (
          (payments ?? []).length === 0 ? (
            <p className="text-sm text-ink/70">No payments yet.</p>
          ) : (
            <table className="w-full text-sm" data-testid="payments">
              <thead className="text-left text-xs text-ink/60">
                <tr>
                  <th className="py-1">Date</th>
                  <th>Item</th>
                  <th>Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(payments ?? []).map((p) => {
                  const st = PAYMENT_STATUS[p.status as string] ?? {
                    label: p.status as string,
                    tone: 'neutral' as const,
                  };
                  return (
                    <tr key={p.id as string} className="border-t border-ink/5">
                      <td className="py-1">{dateTime((p.paid_at ?? p.created_at) as string)}</td>
                      <td>{describe(productNames.get(p.credit_product_id as string))}</td>
                      <td>
                        {formatGBP(p.amount_total_minor as number)}
                        {(p.amount_refunded_minor as number) > 0 &&
                          ` (${formatGBP(p.amount_refunded_minor as number)} refunded)`}
                      </td>
                      <td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        ) : (
          <p className="text-sm text-ink/70">Only owners and administrators can see payments.</p>
        )}
      </Card>

      <Card title="Credit history">
        {(ledger ?? []).length === 0 ? (
          <p className="text-sm text-ink/70">No credit activity yet.</p>
        ) : (
          <table className="w-full text-sm" data-testid="ledger">
            <thead className="text-left text-xs text-ink/60">
              <tr>
                <th className="py-1">Date</th>
                <th>Activity</th>
                <th>Credits</th>
                <th>Type</th>
              </tr>
            </thead>
            <tbody>
              {(ledger ?? []).map((t) => (
                <tr key={t.id as string} className="border-t border-ink/5">
                  <td className="py-1">{dateTime(t.created_at as string)}</td>
                  <td>{LEDGER_LABELS[t.type as string] ?? (t.type as string)}</td>
                  <td className="tabular-nums">{(t.quantity as number) > 0 ? `+${t.quantity}` : String(t.quantity)}</td>
                  <td className="text-ink/60">{SOURCE_LABELS[t.source as string] ?? 'Purchased'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
