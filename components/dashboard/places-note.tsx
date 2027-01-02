import Link from 'next/link';
import { ArrowRightIcon } from '@/components/ui/icons';
import { ProgressBar, ProgressRing } from '@/components/ui/progress';
import { getT } from '@/lib/i18n/server';
import { productAllowance, type Allowance } from '@/lib/plans/allowance';

const PLAN: Record<Allowance['plan'], string> = {
  /* i18n */
  free: 'Free account',
  maker: 'Maker plan',
  studio: 'Studio plan',
  brand: 'Brand plan',
};

/** The plan card of the dashboard: what is used, from the database, and where to see the plans. */
export async function PlanUsage({ organisationId, userId }: { organisationId: string; userId: string }) {
  const t = await getT();
  const a = await productAllowance(organisationId, userId).catch(() => null);
  const free = a?.plan === 'free';
  const used = a && (free ? a.pifs + a.labels : a.products);
  const max = a && (free ? a.limit * 2 : a.limit);
  return (
    <section aria-labelledby="plan-usage-title" data-testid="places-note" className="card flex flex-col gap-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="plan-usage-title" className="text-lg leading-snug">
            {t('Plan usage')}
          </h2>
          {a && (
            <p data-testid="plan" className="text-sm text-muted">
              {t(PLAN[a.plan])}
            </p>
          )}
        </div>
        {a && <ProgressRing value={used!} max={max!} stroke={13} className="h-10 w-10" />}
      </div>
      {!a ? (
        <p className="text-muted">{t('Your product counter could not be loaded.')}</p>
      ) : (
        <>
          {free ? (
            <>
              <Meter
                text={t('{used} of {limit} free PIFs used', { used: a.pifs, limit: a.limit })}
                value={a.pifs}
                max={a.limit}
              />
              <Meter
                text={t('{used} of {limit} free labels used', { used: a.labels, limit: a.limit })}
                value={a.labels}
                max={a.limit}
              />
            </>
          ) : (
            <Meter
              text={t('{used} of {limit} products used', { used: a.products, limit: a.limit })}
              value={a.products}
              max={a.limit}
            />
          )}
          {a.enforced ? (
            <Rule allowance={a} />
          ) : (
            <p className="text-sm text-muted">{t('These limits are not switched on yet.')}</p>
          )}
        </>
      )}
      <Link
        href="/dashboard/credits"
        className="mt-1 inline-flex items-center gap-2 self-start text-sm font-medium text-plum-700 underline-offset-4 hover:underline"
      >
        {t('Plans and billing')}
        <ArrowRightIcon className="h-4 w-4 shrink-0" />
      </Link>
    </section>
  );
}

const Meter = ({ text, value, max }: { text: string; value: number; max: number }) => (
  <div className="flex flex-col gap-1.5">
    <p className="text-sm font-medium">{text}</p>
    <ProgressBar value={value} max={max} />
  </div>
);

/** The same facts in one row above the product list. Nothing while the limits are switched off. */
export async function PlacesNote({ organisationId, userId }: { organisationId: string; userId: string }) {
  const t = await getT();
  const a = await productAllowance(organisationId, userId).catch(() => null);
  if (!a) return <p className="text-muted">{t('Your product counter could not be loaded.')}</p>;
  if (!a.enforced) return null;
  return (
    <section data-testid="places-note" className="card flex items-center gap-4 py-4!">
      <ProgressRing
        value={a.plan === 'free' ? a.pifs + a.labels : a.products}
        max={a.plan === 'free' ? a.limit * 2 : a.limit}
        stroke={13}
        className="h-11 w-11"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="text-base">
          {a.plan === 'free'
            ? t('{pifs} of {limit} free PIFs and {labels} of {limit} free labels used', {
                pifs: a.pifs,
                labels: a.labels,
                limit: a.limit,
              })
            : t('{used} of {limit} products used', { used: a.products, limit: a.limit })}
        </h2>
        <p className="text-sm text-muted">{t(PLAN[a.plan])}</p>
        <Rule allowance={a} />
      </div>
    </section>
  );
}

async function Rule({ allowance: a }: { allowance: Allowance }) {
  const t = await getT();
  return (
    <>
      <p className="max-w-[80ch] text-sm text-muted">
        {a.plan === 'free'
          ? t('A PIF or label counts when you finish it. Later changes do not count again.')
          : t(
              'A product counts when you finish its first PIF or label. Its scents and later changes do not count again.',
            )}
      </p>
      {a.plan !== 'free' && a.products >= a.limit && (
        <p className="text-sm text-amber-900">
          {t('To finish a new product, archive one you no longer sell. It frees its place after 30 days.')}
        </p>
      )}
    </>
  );
}
