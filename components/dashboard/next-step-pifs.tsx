import Link from 'next/link';
import { AlertIcon, FlaskIcon } from '@/components/ui/icons';
import { getT } from '@/lib/i18n/server';
import { MARKET_LABEL, type DashboardPif } from '@/lib/pif/next-step';
import { PifTable, Product } from './pif-table';

/** The checked PIFs, with only the values the table in the browser needs. */
export function PifOverview({ pifs, canEdit }: { pifs: DashboardPif[]; canEdit: boolean }) {
  return (
    <PifTable
      canEdit={canEdit}
      pifs={pifs.map((p) => ({
        id: p.id,
        name: p.productName,
        market: p.market,
        href: `/dashboard/pifs/${p.id}/${p.check?.next?.step ?? p.currentStep}`,
        check: p.check && {
          items: p.check.items.map((i) => i.present),
          present: p.check.present,
          supplied: p.check.supplied,
        },
        cpsrMissing: p.cpsrStatus === 'missing',
      }))}
    />
  );
}

const SHOWN = 6;

/** The PIFs for which no CPSR has been uploaded: work for the safety assessor, not for the customer. */
export async function AssessorPanel({ pifs }: { pifs: DashboardPif[] }) {
  const t = await getT();
  const missing = pifs.filter((p) => p.cpsrStatus === 'missing');
  if (!missing.length) return null;
  const more = missing.length - SHOWN;
  return (
    <section
      aria-labelledby="assessor-title"
      data-testid="needs-assessor"
      className="card border-lavender bg-linear-to-b from-[#fbf4ff] to-[#f5f1fe]"
    >
      <div className="flex gap-2.5">
        <AlertIcon className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
        <div>
          <h2 id="assessor-title" className="text-lg leading-snug">
            {t('Needs your safety assessor')}
          </h2>
          <p className="text-sm text-muted">{t('Professional CPSR missing')}</p>
        </div>
      </div>
      <ul className="mt-3 divide-y divide-plum-900/8">
        {missing.slice(0, SHOWN).map((p) => (
          <li key={p.id} className="flex items-center gap-3 py-3 last:pb-0">
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-plum-100 text-plum-700"
            >
              <FlaskIcon className="h-4.5 w-4.5" />
            </span>
            <Link href={`/dashboard/pifs/${p.id}/5`} className="min-w-0 flex-1 underline-offset-4 hover:underline">
              <Product name={p.productName} market={t(MARKET_LABEL[p.market])} />
            </Link>
            <span className="shrink-0 rounded-full bg-red-100 px-2.5 py-0.5 text-[0.8125rem] font-medium text-red-800">
              {t('Missing')}
            </span>
          </li>
        ))}
        {more > 0 && <li className="pt-3 text-muted">{t.n(more, '{count} more PIF', '{count} more PIFs')}</li>}
      </ul>
    </section>
  );
}
