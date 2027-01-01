import { formatDate } from '@/components/dashboard/format';
import { getCreditSummary } from '@/lib/credits';
import { getT } from '@/lib/i18n/server';
import { selectedOrganisation } from '@/lib/pif/context';

/** Balances are always read from the server; nothing here is trusted from the browser. */
export async function CreditSummaryCard({
  organisationId,
  bare = false,
}: { organisationId?: string; bare?: boolean } = {}) {
  const orgId = organisationId ?? (await selectedOrganisation()).selected?.organisationId;
  if (!orgId) return null;
  const [s, t] = await Promise.all([getCreditSummary(orgId), getT()]);
  const date = (iso: string | null) => (iso ? formatDate(t.locale, iso) : null);
  const billingDate = date(s.cancel_at_period_end ? s.subscription_period_end : s.next_billing_date);
  const onHold = s.purchased_restricted + s.allowance_restricted;
  const figure = 'text-3xl font-semibold tracking-tight text-plum-900';
  const fact = 'font-semibold text-plum-900';
  return (
    <div className={`flex flex-col gap-4 ${bare ? '' : 'rounded-2xl border border-line bg-surface p-6'}`}>
      <dl className="grid grid-cols-2 items-start gap-x-8 gap-y-5 sm:flex sm:items-end sm:flex-wrap sm:gap-x-14">
        <div className="flex flex-col-reverse">
          <dt className="text-sm text-muted">{t('Purchased credits')}</dt>
          <dd data-testid="purchased" className={figure}>
            {s.purchased_available}
          </dd>
        </div>
        <div className="flex flex-col-reverse">
          <dt className="text-sm text-muted">{t('Included credits remaining')}</dt>
          <dd data-testid="allowance" className={figure}>
            {s.allowance_available}
          </dd>
        </div>
        <div className="flex flex-col-reverse">
          <dt className="text-sm text-muted">{t('Plan')}</dt>
          <dd data-testid="plan" className={fact}>
            {s.subscribed ? (s.interval === 'year' ? t('Annual') : t('Monthly')) : t('Free account')}
          </dd>
        </div>
        <div className="flex flex-col-reverse">
          <dt className="text-sm text-muted">
            {s.cancel_at_period_end ? t('Subscription ends') : t('Next billing date')}
          </dt>
          <dd data-testid="next-billing" className={fact}>
            {billingDate ?? t('None')}
          </dd>
        </div>
      </dl>
      {(s.signup_available ?? 0) > 0 && (
        <p data-testid="signup-credits">
          {s.signup_expires_at
            ? t('Free signup credits: {count}. They expire on {date}.', {
                count: s.signup_available,
                date: formatDate(t.locale, s.signup_expires_at),
              })
            : t('Free signup credits: {count}.', { count: s.signup_available })}
        </p>
      )}
      {(s.subscription_lots ?? []).length > 1 && (
        <ul data-testid="subscription-lots">
          {s.subscription_lots.map((l) => (
            <li key={l.expires_at}>
              {t.n(
                l.available,
                '{count} included credit expires on {date}',
                '{count} included credits expire on {date}',
                { date: formatDate(t.locale, l.expires_at) },
              )}
            </li>
          ))}
        </ul>
      )}
      {onHold > 0 && (
        <p data-testid="credits-on-hold" className="max-w-[70ch] text-amber-900">
          {t.n(
            onHold,
            '{count} credit is on hold while a payment dispute is reviewed. It becomes available again if the dispute is resolved in your favour.',
            '{count} credits are on hold while a payment dispute is reviewed. They become available again if the dispute is resolved in your favour.',
          )}
        </p>
      )}
    </div>
  );
}
