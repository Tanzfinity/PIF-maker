import Link from 'next/link';
import { getCreditSummary } from '@/lib/credits';
import { intlLocale } from '@/lib/i18n/locales';
import { getT } from '@/lib/i18n/server';

/** The small credits note. Balances always come from the server; the full view is Billing & Credits. */
export async function CreditsNote({ organisationId }: { organisationId: string }) {
  const t = await getT();
  const s = await getCreditSummary(organisationId).catch(() => null);
  if (!s) return <p className="text-muted">{t('Your credits could not be loaded.')}</p>;
  const day = (iso: string) =>
    new Intl.DateTimeFormat(intlLocale(t.locale), { dateStyle: 'medium', timeZone: 'Europe/London' }).format(
      new Date(iso),
    );
  const included = s.allowance_available;
  const purchased = s.purchased_available;
  const signup = s.signup_available ?? 0;
  const ends = s.cancel_at_period_end ? s.subscription_period_end : s.next_billing_date;
  return (
    <section data-testid="credits-note" className="flex flex-col gap-0.5">
      <h2 className="text-lg">{t.n(included + purchased + signup, '{count} credit', '{count} credits')}</h2>
      <p className="text-muted" data-testid="plan">
        {s.subscribed ? (s.interval === 'year' ? t('Annual plan') : t('Monthly plan')) : t('Free account')}
      </p>
      {(s.subscribed || included > 0) && (
        <p className="text-muted">{t('{included} included, {purchased} purchased', { included, purchased })}</p>
      )}
      {signup > 0 && (
        <p className="text-muted">{t.n(signup, '{count} free signup credit', '{count} free signup credits')}</p>
      )}
      {s.subscribed && ends && (
        <p className="text-muted">
          {s.cancel_at_period_end
            ? t('Subscription ends on {date}', { date: day(ends) })
            : t('Next billing date: {date}', { date: day(ends) })}
        </p>
      )}
      <p className="text-muted">{t('Preparing a PIF needs no credits.')}</p>
      <p className="mt-1">
        <Link href="/dashboard/credits" className="font-medium text-plum-700 underline underline-offset-4">
          {t('Billing and credits')}
        </Link>
      </p>
    </section>
  );
}
