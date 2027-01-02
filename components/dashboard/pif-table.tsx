'use client';

import Link from 'next/link';
import { useState } from 'react';
import { StatusTag } from '@/components/pif/status-tag';
import { buttonClass, controlClass } from '@/components/ui/form';
import { SearchIcon } from '@/components/ui/icons';
import { ItemDots } from '@/components/ui/progress';
import { Table, Td, Th } from '@/components/ui/table';
import { useT } from '@/lib/i18n/client';
import type { Translate } from '@/lib/i18n/translate';
import { MARKET_LABEL, type Market } from '@/lib/pif/next-step';

export type PifRow = {
  id: string;
  name: string;
  market: Market;
  href: string;
  /** Null: the PIF could not be checked. */
  check: { items: boolean[]; present: number; supplied: boolean } | null;
  cpsrMissing: boolean;
};

// prettier-ignore
const FILTERS = [ /* i18n */
  { key: 'all', label: 'All' },
  { key: 'incomplete', label: 'Incomplete' },
  { key: 'supplied', label: 'All supplied' },
  { key: 'cpsr', label: 'CPSR missing' },
] as const;
type Filter = (typeof FILTERS)[number]['key'];

const KEEP: Record<Filter, (p: PifRow) => boolean> = {
  all: () => true,
  incomplete: (p) => p.check?.supplied === false,
  supplied: (p) => p.check?.supplied === true,
  cpsr: (p) => p.cpsrMissing,
};

/** The checked PIFs with a name search and filters: a table from `md` up, stacked rows below it. */
export function PifTable({ pifs, canEdit }: { pifs: PifRow[]; canEdit: boolean }) {
  const t = useT();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const words = search.trim().toLocaleLowerCase(t.locale);
  const shown = pifs.filter((p) => KEEP[filter](p) && p.name.toLocaleLowerCase(t.locale).includes(words));

  const open = (p: PifRow) => (
    <Link href={p.href} className={buttonClass('secondary', 'px-3! py-1.5! text-sm!')}>
      {canEdit && p.check?.supplied === false ? t('Continue') : t('Open PIF')}
      <span className="sr-only">
        : {p.name}, {t(MARKET_LABEL[p.market])}
      </span>
    </Link>
  );
  return (
    <div data-testid="recent-pifs">
      <div className="flex flex-wrap items-center gap-3 px-5 pb-4 sm:px-6">
        <label className="relative min-w-0 flex-1 basis-56">
          <span className="sr-only">{t('Search by product name')}</span>
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 h-4.5 w-4.5 -translate-y-1/2 text-muted" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            maxLength={100}
            placeholder={t('Search by product name')}
            className={`${controlClass} w-full py-2! pl-9.5! text-sm!`}
          />
        </label>
        <div
          role="group"
          aria-label={t('Show')}
          className="flex flex-wrap gap-0.5 rounded-lg border border-line-mid bg-surface p-1 text-sm"
        >
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className="rounded-md px-2.5 py-1 text-muted transition-colors hover:text-plum-900 aria-pressed:bg-lavender-100 aria-pressed:font-medium aria-pressed:text-plum-800"
            >
              {t(f.label)}
            </button>
          ))}
        </div>
      </div>
      <p role="status" className={shown.length ? 'sr-only' : 'border-t border-line px-5 py-6 text-muted sm:px-6'}>
        {shown.length ? t.n(shown.length, '{count} PIF', '{count} PIFs') : t('No PIF matches your search.')}
      </p>
      {shown.length > 0 && (
        <>
          <div className="hidden border-y border-line md:block">
            <Table flush label={t('Your PIFs')}>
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
                {shown.map((p) => (
                  <tr key={p.id}>
                    <Td>
                      <Product name={p.name} market={t(MARKET_LABEL[p.market])} />
                    </Td>
                    <Td className="whitespace-nowrap">
                      <Items t={t} check={p.check} />
                    </Td>
                    <Td>{p.check && <StatusTag t={t} status={statusOf(p.check)} />}</Td>
                    <Td className="pr-5! text-right sm:pr-6!">{open(p)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
          <ul className="border-y border-line md:hidden" aria-label={t('Your PIFs')}>
            {shown.map((p) => (
              <li key={p.id} className="flex flex-col gap-3 border-b border-line px-5 py-4 last:border-b-0">
                <div className="flex items-start justify-between gap-4">
                  <Product name={p.name} market={t(MARKET_LABEL[p.market])} />
                  {open(p)}
                </div>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <Items t={t} check={p.check} />
                  {p.check && <StatusTag t={t} status={statusOf(p.check)} />}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** From the same check as the count beside it, so the two cannot disagree. */
const statusOf = (check: { supplied: boolean }) => (check.supplied ? 'documentation_supplied' : 'incomplete');

export const Product = ({ name, market }: { name: string; market: string }) => (
  <span className="flex min-w-0 flex-col">
    <span className="leading-snug font-medium wrap-anywhere text-plum-900">{name}</span>
    <span className="text-sm text-muted">{market}</span>
  </span>
);

function Items({ t, check }: { t: Translate; check: PifRow['check'] }) {
  if (!check) return <span className="text-sm text-muted">{t('Could not be checked')}</span>;
  return (
    <span className="flex flex-col gap-1.5">
      <ItemDots items={check.items} />
      <span className="text-[0.8125rem] text-muted">
        {t('{present} of {total} present', { present: check.present, total: check.items.length })}
      </span>
    </span>
  );
}
