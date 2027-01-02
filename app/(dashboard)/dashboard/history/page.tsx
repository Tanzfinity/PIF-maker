import type { Metadata } from 'next';
import { formatDate } from '@/components/dashboard/format';
import { Button, Field, PageTitle, Select } from '@/components/ui/form';
import { TabLinks } from '@/components/ui/tabs';
import { TextLink } from '@/components/ui/text-link';
import { hasRole } from '@/lib/auth/session';
import { readAll } from '@/lib/database/read-all';
import { userClient } from '@/lib/database/server';
import { intlLocale } from '@/lib/i18n/locales';
import { getT } from '@/lib/i18n/server';
import type { Translate } from '@/lib/i18n/translate';
import type { Entry, FieldChange } from '@/lib/pif/change-log';
import { CHANGE_KINDS, type ChangeKind } from '@/lib/pif/change-log-fields';
import { historyHref, loadActivity, loadChanges, parseHistoryFilters } from '@/lib/pif/change-log-load';
import { currentOrg } from '@/lib/pif/context';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Change history'), robots: { index: false, follow: false } };
}

const LONG = 90;
const isLong = (c: FieldChange) => c.before.length > LONG || c.after.length > LONG;

/** Old and new value. A value that was only added or only removed is shown on its own. */
function Values({ e, t }: { e: Entry; t: Translate }) {
  const several = (e.group?.items.length ?? 0) > 1;
  const name = (c: FieldChange) =>
    several && c.item ? t('{ingredient}: {field}', { ingredient: c.item, field: c.label }) : c.label;
  const value = (label: string, text: string) => (
    <div className="min-w-0">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="wrap-anywhere whitespace-pre-wrap">{text}</dd>
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      {e.changes.map((c, i) => (
        <dl key={i} className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {c.before && value(t('{field}, before', { field: name(c) }), c.before)}
          {c.after && value(c.before ? t('{field}, after', { field: name(c) }) : name(c), c.after)}
        </dl>
      ))}
    </div>
  );
}

function Item({ e, t }: { e: Entry; t: Translate }) {
  const time = new Intl.DateTimeFormat(intlLocale(t.locale), { timeStyle: 'short', timeZone: 'Europe/London' });
  const items = e.group && e.group.items.length > 1 && !e.changes.length ? e.group.items : null;
  return (
    <li
      data-testid="history-entry"
      className="grid gap-x-6 gap-y-1 border-b border-line py-4 sm:grid-cols-[4.5rem_minmax(0,1fr)] xl:grid-cols-[4.5rem_minmax(0,1fr)_14rem]"
    >
      <time dateTime={e.at} className="text-muted tabular-nums">
        {time.format(new Date(e.at))}
      </time>
      <div className="flex min-w-0 flex-col gap-2">
        <p className="font-medium wrap-anywhere text-plum-900">{e.sentence}</p>
        {e.changes.length > 2 && (
          <p className="text-muted wrap-anywhere">{[...new Set(e.changes.map((c) => c.item ?? c.label))].join(', ')}</p>
        )}
        {items && <p className="text-muted wrap-anywhere">{items.join(', ')}</p>}
        {e.changes.length > 0 &&
          (e.changes.length > 2 || e.changes.some(isLong) ? (
            <details>
              <summary className="w-fit cursor-pointer text-plum-700 underline underline-offset-4">
                {t('Show old and new text')}
              </summary>
              <div className="pt-3">
                <Values e={e} t={t} />
              </div>
            </details>
          ) : (
            <Values e={e} t={t} />
          ))}
      </div>
      <p className="text-muted sm:col-start-2 xl:col-start-3">{e.actor}</p>
    </li>
  );
}

/** Entries of one day under one heading, in the order they were read. */
function byDay(entries: Entry[], t: Translate) {
  const days = new Map<string, Entry[]>();
  for (const e of entries) {
    const day = formatDate(t.locale, e.at, 'long');
    days.set(day, [...(days.get(day) ?? []), e]);
  }
  return [...days];
}

export default async function HistoryPage({ searchParams }: PageProps<'/dashboard/history'>) {
  const [{ org }, t, params] = await Promise.all([currentOrg(), getT(), searchParams]);
  const db = await userClient();
  const filters = parseHistoryFilters(params);
  // The database decides (RLS: admins and owners); the page only avoids offering an empty list.
  const mayReadActivity = hasRole(org.role, 'admin');
  const activity = filters.view === 'activity' && mayReadActivity;
  const [history, products] = await Promise.all([
    activity ? loadActivity(db, org.organisationId, filters.from, t) : loadChanges(db, org.organisationId, filters, t),
    activity
      ? null
      : readAll<{ id: string; name: string }>((from, to) =>
          db
            .from('products')
            .select('id, name', { count: 'exact' })
            .eq('organisation_id', org.organisationId)
            .order('name')
            .order('id')
            .range(from, to),
        ),
  ]);
  const filtered = !activity && Boolean(filters.product || filters.kind);
  const here = activity ? ({ view: 'activity' } as const) : { product: filters.product, kind: filters.kind };

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        description={t(
          'What was changed, when and by whom. The newest changes come first, and times are UK time. This record cannot be edited.',
        )}
      >
        {t('Change history')}
      </PageTitle>

      {mayReadActivity ? (
        <TabLinks
          label={t('Change history sections')}
          items={[
            { label: t('Changes'), href: '/dashboard/history', current: !activity },
            { label: t('Downloads and account activity'), href: historyHref({ view: 'activity' }), current: activity },
          ]}
        />
      ) : (
        <p role="note" className="max-w-[70ch] text-muted" data-testid="activity-restricted">
          {t('Downloads, invitations and account requests are also recorded. Only admins and owners can see them.')}
        </p>
      )}

      {!activity && (
        <form
          method="get"
          action="/dashboard/history"
          role="search"
          aria-label={t('Filter changes')}
          className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-[repeat(2,minmax(12rem,22rem))_auto]"
        >
          <Field label={t('Product')}>
            <Select name="product" defaultValue={filters.product ?? ''} key={`product-${filters.product}`}>
              <option value="">{t('All products')}</option>
              {products?.rows.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('Kind of change')}>
            <Select name="kind" defaultValue={filters.kind ?? ''} key={`kind-${filters.kind}`}>
              <option value="">{t('All changes')}</option>
              {(Object.keys(CHANGE_KINDS) as ChangeKind[]).map((k) => (
                <option key={k} value={k}>
                  {t(CHANGE_KINDS[k])}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex flex-wrap items-center gap-4">
            <Button variant="secondary">{t('Apply filters')}</Button>
            {filtered && <TextLink href="/dashboard/history">{t('Clear filters')}</TextLink>}
          </div>
        </form>
      )}

      {!history ? (
        <p role="alert" className="max-w-[70ch] text-red-800">
          {t('We could not load the change history. Nothing has been lost. Please try again.')}
        </p>
      ) : (
        <>
          {history.entries.length === 0 && (
            <p className="max-w-[70ch]" data-testid="no-history">
              {history.partial
                ? t('Nothing found in the part of the history searched so far.')
                : filters.from
                  ? t('There are no older entries.')
                  : filtered
                    ? t('No changes match these filters.')
                    : t('Nothing has been recorded yet.')}
            </p>
          )}
          {byDay(history.entries, t).map(([day, entries]) => (
            <section key={day} aria-label={day} className="card pb-1!">
              <h2 className="border-b border-line pb-3 text-lg">{day}</h2>
              <ol>
                {entries.map((e, i) => (
                  <Item key={i} e={e} t={t} />
                ))}
              </ol>
            </section>
          ))}
          {(history.next || filters.from) && (
            <nav aria-label={t('Pages')} className="flex flex-wrap items-center gap-x-6 gap-y-2">
              {filters.from && <TextLink href={historyHref(here)}>{t('Back to the newest')}</TextLink>}
              {history.next && (
                <TextLink href={historyHref({ ...here, from: history.next })}>
                  {history.partial ? t('Search further back') : t('Older entries')}
                </TextLink>
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
