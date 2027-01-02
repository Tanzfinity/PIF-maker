import { getT } from '@/lib/i18n/server';
import { productAllowance, type Allowance } from '@/lib/plans/allowance';

const PLAN: Record<Allowance['plan'], string> = {
  /* i18n */
  free: 'Free account',
  maker: 'Maker plan',
  studio: 'Studio plan',
  brand: 'Brand plan',
};

/** How much of the plan is used. Nothing while the limits are switched off. */
export async function PlacesNote({ organisationId, userId }: { organisationId: string; userId: string }) {
  const t = await getT();
  const a = await productAllowance(organisationId, userId).catch(() => null);
  if (!a) return <p className="text-muted">{t('Your product counter could not be loaded.')}</p>;
  if (!a.enforced) return null;
  const full = a.plan !== 'free' && a.products >= a.limit;
  return (
    <section data-testid="places-note" className="flex max-w-[70ch] flex-col gap-0.5">
      <h2 className="text-lg">
        {a.plan === 'free'
          ? t('{pifs} of {limit} free PIFs and {labels} of {limit} free labels used', {
              pifs: a.pifs,
              labels: a.labels,
              limit: a.limit,
            })
          : t('{used} of {limit} products used', { used: a.products, limit: a.limit })}
      </h2>
      <p className="text-muted">{t(PLAN[a.plan])}</p>
      <p className="text-muted">
        {a.plan === 'free'
          ? t('A PIF or label counts when you finish it. Later changes do not count again.')
          : t(
              'A product counts when you finish its first PIF or label. Its scents and later changes do not count again.',
            )}
      </p>
      {full && (
        <p className="text-amber-900">
          {t('To finish a new product, archive one you no longer sell. It frees its place after 30 days.')}
        </p>
      )}
    </section>
  );
}
