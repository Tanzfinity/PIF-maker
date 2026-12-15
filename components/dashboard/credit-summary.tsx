import { selectedOrganisation } from '@/lib/pif/context';
import { getCreditSummary } from '@/lib/credits';

const date = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(new Date(iso))
    : '—';

/** Balances are always read from the server; nothing here is trusted from the browser. */
export async function CreditSummaryCard({ organisationId }: { organisationId?: string } = {}) {
  const orgId = organisationId ?? (await selectedOrganisation()).selected?.organisationId;
  if (!orgId) return null;
  const s = await getCreditSummary(orgId);
  return (
    <dl className="grid grid-cols-2 gap-4 rounded-lg border border-ink/10 bg-white p-6 sm:grid-cols-4">
      <div>
        <dt className="text-xs text-ink/60">Plan</dt>
        <dd data-testid="plan" className="font-medium">
          {s.subscribed ? (s.interval === 'year' ? 'Annual' : 'Monthly') : 'Free account'}
        </dd>
      </div>
      <div>
        <dt className="text-xs text-ink/60">Included credits remaining</dt>
        <dd data-testid="allowance" className="text-2xl font-semibold">
          {s.allowance_available}
        </dd>
      </div>
      <div>
        <dt className="text-xs text-ink/60">Purchased credits</dt>
        <dd data-testid="purchased" className="text-2xl font-semibold">
          {s.purchased_available}
        </dd>
      </div>
      <div>
        <dt className="text-xs text-ink/60">{s.cancel_at_period_end ? 'Subscription ends' : 'Next billing date'}</dt>
        <dd data-testid="next-billing" className="font-medium">
          {date(s.cancel_at_period_end ? s.subscription_period_end : s.next_billing_date)}
        </dd>
      </div>
      {s.purchased_restricted + s.allowance_restricted > 0 && (
        <p data-testid="credits-on-hold" className="col-span-full text-sm text-amber-900">
          {s.purchased_restricted + s.allowance_restricted} credit
          {s.purchased_restricted + s.allowance_restricted === 1 ? ' is' : 's are'} on hold while a payment dispute is
          reviewed. They become available again if the dispute is resolved in your favour.
        </p>
      )}
    </dl>
  );
}
