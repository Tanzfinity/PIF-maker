import Link from 'next/link';
import { StatusBadges } from '@/components/pif/status-badges';
import { ItemSquares } from '@/components/ui/progress';
import { Table, Td, Th } from '@/components/ui/table';
import { getT } from '@/lib/i18n/server';
import { MARKET_LABEL, type DashboardPif } from '@/lib/pif/next-step';

const href = (p: DashboardPif) => `/dashboard/pifs/${p.id}/${p.check?.next?.step ?? p.currentStep}`;

/** The checked PIFs: a table from `md` up, stacked rows below it. */
export async function PifOverview({ pifs }: { pifs: DashboardPif[] }) {
  const t = await getT();
  const open = (p: DashboardPif) => (
    <Link
      href={href(p)}
      aria-label={t('Open {product}, {market}', { product: p.productName, market: t(MARKET_LABEL[p.market]) })}
      className="font-semibold text-plum-700 underline underline-offset-4 hover:text-plum-900"
    >
      {t('Open')}
    </Link>
  );
  return (
    <div data-testid="recent-pifs">
      <div className="hidden md:block">
        <Table label={t('Your PIFs')}>
          <thead>
            <tr>
              <Th>{t('Product and market')}</Th>
              <Th>{t('Required items')}</Th>
              <Th>{t('Status')}</Th>
              <Th>
                <span className="sr-only">{t('Actions')}</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {pifs.map((p) => (
              <tr key={p.id}>
                <Td>
                  <Product pif={p} />
                </Td>
                <Td className="whitespace-nowrap">
                  <Items pif={p} />
                </Td>
                <Td>
                  <Status pif={p} />
                </Td>
                <Td className="pr-0! text-right whitespace-nowrap">{open(p)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      <ul className="border-t border-line-strong md:hidden" aria-label={t('Your PIFs')}>
        {pifs.map((p) => (
          <li key={p.id} className="flex flex-col gap-3 border-b border-line py-4">
            <div className="flex items-start justify-between gap-4">
              <Product pif={p} />
              {open(p)}
            </div>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <Items pif={p} />
              <Status pif={p} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

async function Product({ pif }: { pif: DashboardPif }) {
  const t = await getT();
  return (
    <span className="flex min-w-0 flex-col">
      <span className="font-semibold wrap-anywhere text-plum-900">{pif.productName}</span>
      <span className="text-muted">{t(MARKET_LABEL[pif.market])}</span>
    </span>
  );
}

async function Items({ pif: { check } }: { pif: DashboardPif }) {
  const t = await getT();
  if (!check) return <span className="text-sm text-muted">{t('Could not be checked')}</span>;
  return (
    <span className="flex min-w-44 flex-col gap-1">
      <ItemSquares items={check.items.map((i) => i.present)} />
      <span className="text-sm text-muted">
        {t('{present} of {total} present', { present: check.present, total: check.items.length })}
      </span>
    </span>
  );
}

/** From the same check as the count beside it, so the two cannot disagree. */
const Status = ({ pif: { check } }: { pif: DashboardPif }) =>
  check && <StatusBadges documentation_status={check.supplied ? 'documentation_supplied' : 'incomplete'} />;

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
      className="rounded-2xl bg-lavender-100 p-5 sm:p-6"
    >
      <h2 id="assessor-title" className="text-lg">
        {t('Needs your safety assessor')}
      </h2>
      <p className="text-muted">{t('Professional CPSR missing')}</p>
      <ul className="mt-3">
        {missing.slice(0, SHOWN).map((p) => (
          <li key={p.id} className="border-t border-lavender/70 py-3 last:pb-0">
            <Product pif={p} />
          </li>
        ))}
        {more > 0 && (
          <li className="border-t border-lavender/70 pt-3 text-muted">
            {t.n(more, '{count} more PIF', '{count} more PIFs')}
          </li>
        )}
      </ul>
    </section>
  );
}
