import { selectedOrganisation } from '@/lib/pif/context';
import { getCreditSummary } from '@/lib/credits';

const date = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(new Date(iso))
    : '—';

/** Balances are always read from the server; nothing here is trusted from the browser. */
export async function CreditSummaryCard({
  organisationId,
  bare = false,
}: { organisationId?: string; bare?: boolean } = {}) {
  const orgId = organisationId ?? (await selectedOrganisation()).selected?.organisationId;
  if (!orgId) return null;
  const s = await getCreditSummary(orgId);
  return (
    <div className={bare ? 'flex flex-col gap-4' : 'flex flex-col gap-4 rounded-lg border border-line bg-surface p-6'}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
        <div>
          <dt className="text-xs text-muted">Plan</dt>
          <dd data-testid="plan" className="mt-1 font-medium text-plum-900">
            {s.subscribed ? (s.interval === 'year' ? 'Annual' : 'Monthly') : 'Free account'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Included credits remaining</dt>
          <dd data-testid="allowance" className="font-semibold tracking-tight text-3xl text-plum-900">
            {s.allowance_available}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Purchased credits</dt>
          <dd data-testid="purchased" className="font-semibold tracking-tight text-3xl text-plum-900">
            {s.purchased_available}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{s.cancel_at_period_end ? 'Subscription ends' : 'Next billing date'}</dt>
          <dd data-testid="next-billing" className="mt-1 font-medium text-plum-900">
            {date(s.cancel_at_period_end ? s.subscription_period_end : s.next_billing_date)}
          </dd>
        </div>
      </dl>
      {(s.signup_available ?? 0) > 0 && (
        <p data-testid="signup-credits" className="text-sm text-ink">
          Free signup credits: {s.signup_available} (expire on {date(s.signup_expires_at)})
        </p>
      )}
      {(s.subscription_lots ?? []).length > 1 && (
        <ul data-testid="subscription-lots" className="text-sm text-ink">
          {s.subscription_lots.map((l) => (
            <li key={l.expires_at}>
              {l.available} included credit{l.available === 1 ? '' : 's'} expire on {date(l.expires_at)}
            </li>
          ))}
        </ul>
      )}
      {s.purchased_restricted + s.allowance_restricted > 0 && (
        <p data-testid="credits-on-hold" className="text-sm text-amber-900">
          {s.purchased_restricted + s.allowance_restricted} credit
          {s.purchased_restricted + s.allowance_restricted === 1 ? ' is' : 's are'} on hold while a payment dispute is
          reviewed. They become available again if the dispute is resolved in your favour.
        </p>
      )}
    </div>
  );
}
