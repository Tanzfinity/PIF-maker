import { getT } from '@/lib/i18n/server';
import { advertisedPricing, formatPrice } from '@/lib/marketing/pricing';

const head = 'border-b border-line-strong py-2.5 pr-4 text-sm font-medium text-muted';
const cell = 'border-b border-line py-3.5 pr-4';

/** The free account and the monthly plans, from the central pricing configuration. */
export async function PlanTable() {
  const t = await getT();
  const { plans } = advertisedPricing();
  return (
    <table className="w-full border-collapse text-left" data-testid="pricing-plans">
      <caption className="sr-only">{t('Monthly plans')}</caption>
      <thead>
        <tr>
          <th scope="col" className={head}>
            {t('Plan')}
          </th>
          <th scope="col" className={head}>
            {t('Price each month')}
          </th>
          <th scope="col" className={head}>
            {t('PIF credits included')}
          </th>
        </tr>
      </thead>
      <tbody>
        {[{ key: 'free', name: t('Free'), amountMinor: 0, credits: 0 }, ...plans].map((p) => (
          <tr key={p.key}>
            <th scope="row" className={`${cell} font-semibold text-plum-900`}>
              {p.name}
            </th>
            <td className={`${cell} text-xl font-semibold text-plum-900`}>{formatPrice(p.amountMinor, t.locale)}</td>
            <td className={cell}>
              {p.credits === 0
                ? t('None each month')
                : t.n(p.credits, '{count} credit a month', '{count} credits a month')}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One-time credit packs, from the central pricing configuration. */
export async function PackTable() {
  const t = await getT();
  const { packs } = advertisedPricing();
  return (
    <table className="w-full border-collapse text-left" data-testid="pricing-packs">
      <caption className="sr-only">{t('Credit pack prices')}</caption>
      <thead>
        <tr>
          <th scope="col" className={`${head} w-1/2`}>
            {t('Pack')}
          </th>
          <th scope="col" className={head}>
            {t('Price')}
          </th>
        </tr>
      </thead>
      <tbody>
        {packs.map((p) => (
          <tr key={p.key}>
            <td className={cell}>{t.n(p.credits, '{count} PIF credit', '{count} PIF credits')}</td>
            <td className={`${cell} text-xl font-semibold text-plum-900`}>{formatPrice(p.amountMinor, t.locale)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Nothing can be bought yet: shown wherever prices are. */
export async function PriceNote() {
  const t = await getT();
  return (
    <p className="max-w-[70ch] text-sm text-muted">
      {t(
        'These are test prices for the preview and are not final. Paid plans, credit packs and final PDF generation are not yet available.',
      )}
    </p>
  );
}
