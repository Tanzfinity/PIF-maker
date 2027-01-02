'use client';

import { useState, useTransition, type ComponentProps, type ReactNode } from 'react';
import { saveIngredients, type IngredientInput } from '@/app/(dashboard)/dashboard/_actions/products';
import { buttonClass } from '@/components/ui/form';
import { intlLocale } from '@/lib/i18n/locales';
import { useT } from '@/lib/i18n/client';
import { importIngredients, parsePercent } from '@/lib/pif/csv';
import type { IngredientRow } from '@/lib/pif/records';

type Row = IngredientInput & { key: string; concentration_text: string };

let seq = 0;
const key = () => `k${++seq}`;

type Loose = {
  id?: string;
  inci_name?: string | null;
  trade_name?: string | null;
  cas_no?: string | null;
  concentration_value?: number | string | null;
  concentration_original?: string | null;
  function?: string | null;
  supplier_name?: string | null;
};

function toRow(i: Loose): Row {
  const original = i.concentration_original ?? (i.concentration_value != null ? String(i.concentration_value) : '');
  return {
    key: key(),
    id: i.id,
    inci_name: i.inci_name ?? null,
    trade_name: i.trade_name ?? null,
    cas_no: i.cas_no ?? null,
    concentration_value: i.concentration_value == null ? null : Number(i.concentration_value),
    concentration_unit: '%',
    concentration_original: i.concentration_original ?? null,
    function: i.function ?? null,
    supplier_name: i.supplier_name ?? null,
    concentration_text: original,
  };
}

/** The text columns; the row number completes the accessible name. */
/* prettier-ignore */
const TEXT_FIELDS = [ /* i18n */
  { key: 'inci_name', label: 'INCI name', rowLabel: 'INCI name {row}', max: 300 },
  { key: 'trade_name', label: 'Trade name', rowLabel: 'Trade name {row}', max: 300 },
  { key: 'cas_no', label: 'CAS number', rowLabel: 'CAS no {row}', max: 300 },
  { key: 'function', label: 'Function', rowLabel: 'Function {row}', max: 200 },
  { key: 'supplier_name', label: 'Supplier', rowLabel: 'Supplier name {row}', max: 200 },
] as const;

/**
 * One field of a row. In a wide container the rows are a table; in a narrow one each row becomes a small
 * labelled grid, so nothing scrolls sideways. The explicit table roles keep the table's meaning when the
 * display changes. Widths are in percent, because the actions column exists only while editing.
 */
const LAYOUT = {
  inci_name: 'col-span-2 @lg:col-span-6 @4xl:w-[22%]',
  trade_name: 'col-span-2 @lg:col-span-6 @4xl:w-[12%]',
  cas_no: '@lg:col-span-3 @4xl:w-[10%]',
  concentration: '@lg:col-span-2 @4xl:w-[8%]',
  function: 'col-span-2 @lg:col-span-3 @4xl:w-[17%]',
  supplier_name: 'col-span-2 @lg:col-span-4 @4xl:w-[18%]',
} as const;
const headClass = 'px-1 py-2 text-[0.8125rem] font-medium text-muted';
const box =
  'col-start-1 row-start-1 w-full rounded-lg border px-2.5 py-2 text-[0.9375rem] leading-normal whitespace-pre-wrap wrap-anywhere';

/** A one-line field that grows when its text needs more lines, so long names are never cut off. */
function GrowingField({
  value,
  onChange,
  ...props
}: { value: string; onChange: (v: string) => void } & Pick<
  ComponentProps<'textarea'>,
  'aria-label' | 'maxLength' | 'disabled'
>) {
  return (
    <span className="grid">
      <span aria-hidden="true" className={`${box} invisible border-transparent`}>
        {value}{' '}
      </span>
      <textarea
        {...props}
        rows={1}
        value={value}
        // These are single-line values: a line break is never part of them.
        onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, ' '))}
        onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.preventDefault()}
        className={`${box} resize-none overflow-hidden border-line-strong bg-surface text-ink focus:border-plum-600 focus:ring-2 focus:ring-lavender focus:outline-none disabled:border-transparent disabled:bg-transparent disabled:px-0`}
      />
    </span>
  );
}

export function IngredientEditor({
  formulationId,
  revision: initialRevision,
  initial,
  editable,
}: {
  formulationId: string;
  revision: number;
  initial: IngredientRow[];
  editable: boolean;
}) {
  const t = useT();
  const [rows, setRows] = useState<Row[]>(() => initial.map(toRow));
  const [revision, setRevision] = useState(initialRevision);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error' | 'conflict'; text: string } | null>(null);
  const [pending, start] = useTransition();

  const update = (k: string, patch: Partial<Row>) => {
    setRows((rs) => rs.map((r) => (r.key === k ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  const move = (i: number, d: number) => {
    setRows((rs) => {
      const j = i + d;
      if (j < 0 || j >= rs.length) return rs;
      const copy = [...rs];
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    });
    setDirty(true);
  };

  const total = rows.reduce((s, r) => s + (r.concentration_value ?? 0), 0);

  function save() {
    start(async () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the client-only key is dropped
      const items = rows.map(({ key: _k, concentration_text, ...r }) => ({
        ...r,
        concentration_original: concentration_text.trim() || null,
        concentration_value: parsePercent(concentration_text),
      }));
      const res = await saveIngredients({ formulationId, revision, items });
      if (res.ok) {
        setRevision(res.revision);
        setDirty(false);
        setStatus({ kind: 'ok', text: t('Ingredients saved.') });
      } else setStatus({ kind: res.conflict ? 'conflict' : 'error', text: res.error });
    });
  }

  async function onImport(file: File | undefined) {
    if (!file) return;
    if (file.size > 1_000_000)
      return setStatus({ kind: 'error', text: t('The CSV file is too large (1 MB maximum).') });
    const { rows: imported, error } = importIngredients(await file.text());
    if (error) return setStatus({ kind: 'error', text: t(error) });
    setRows((rs) => [...rs, ...imported.map(toRow)]);
    setDirty(true);
    setStatus({
      kind: 'ok',
      text: t.n(
        imported.length,
        '{count} row added from the CSV. Check it, then save.',
        '{count} rows added from the CSV. Check them, then save.',
      ),
    });
  }

  const textCell = (r: Row, i: number, f: (typeof TEXT_FIELDS)[number]) => (
    <Cell key={f.key} label={t(f.label)} className={LAYOUT[f.key]}>
      <GrowingField
        aria-label={t(f.rowLabel, { row: i + 1 })}
        value={r[f.key] ?? ''}
        maxLength={f.max}
        disabled={!editable}
        onChange={(v) => update(r.key, { [f.key]: v || null })}
      />
    </Cell>
  );
  const percent = new Intl.NumberFormat(intlLocale(t.locale), { maximumFractionDigits: 4 }).format(total);
  const iconButton = 'rounded-md px-1.5 py-1.5 text-muted hover:bg-plum-50 hover:text-plum-900';

  return (
    <section className="card @container flex flex-col gap-4" aria-label={t('Ingredients')}>
      <div className="flex flex-col gap-1">
        <h2 className="text-xl">{t('Ingredients')}</h2>
        <p className="text-muted">
          {t('Enter each ingredient as it appears on your formula sheet. Values are kept as typed.')}
        </p>
      </div>
      <table
        role="table"
        aria-label={t('Ingredient table')}
        className="block w-full border-collapse text-left @4xl:table @4xl:table-fixed"
        data-testid="ingredients-table"
      >
        <thead role="rowgroup" className="sr-only @4xl:not-sr-only @4xl:table-header-group">
          <tr role="row" className="border-b border-line-strong">
            <th role="columnheader" scope="col" className={`${headClass} w-[3%] pl-0`}>
              #
            </th>
            {TEXT_FIELDS.slice(0, 3).map((f) => (
              <th key={f.key} role="columnheader" scope="col" className={`${headClass} ${LAYOUT[f.key]}`}>
                {t(f.label)}
              </th>
            ))}
            <th role="columnheader" scope="col" className={`${headClass} ${LAYOUT.concentration}`}>
              {t('Percent')}
            </th>
            {TEXT_FIELDS.slice(3).map((f) => (
              <th key={f.key} role="columnheader" scope="col" className={`${headClass} ${LAYOUT[f.key]}`}>
                {t(f.label)}
              </th>
            ))}
            {editable && (
              <th role="columnheader" scope="col" className="w-[10%]">
                <span className="sr-only">{t('Row actions')}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody role="rowgroup" className="block @4xl:table-row-group">
          {rows.map((r, i) => (
            <tr
              key={r.key}
              role="row"
              className="grid grid-cols-2 items-start gap-x-2 gap-y-2.5 border-b border-line py-4 @lg:grid-cols-12 @4xl:table-row"
            >
              <td
                role="cell"
                className="text-sm text-muted @lg:col-span-6 @4xl:table-cell @4xl:py-1.5 @4xl:pt-4 @4xl:align-top"
              >
                {i + 1}
              </td>
              {TEXT_FIELDS.slice(0, 3).map((f) => textCell(r, i, f))}
              <Cell label={t('Percent')} className={LAYOUT.concentration}>
                <GrowingField
                  aria-label={t('Concentration {row}', { row: i + 1 })}
                  value={r.concentration_text}
                  maxLength={100}
                  disabled={!editable}
                  onChange={(v) => update(r.key, { concentration_text: v, concentration_value: parsePercent(v) })}
                />
                {r.concentration_text && parsePercent(r.concentration_text) === null && (
                  <span className="text-[0.8125rem] text-amber-800">{t('Kept as typed; not a number')}</span>
                )}
              </Cell>
              {TEXT_FIELDS.slice(3).map((f) => textCell(r, i, f))}
              {editable && (
                <td
                  role="cell"
                  className="col-start-2 row-start-1 -my-1.5 text-right whitespace-nowrap @lg:col-span-6 @lg:col-start-7 @4xl:table-cell @4xl:py-2 @4xl:align-top"
                >
                  <button
                    type="button"
                    className={iconButton}
                    aria-label={t('Move row {row} up', { row: i + 1 })}
                    onClick={() => move(i, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className={iconButton}
                    aria-label={t('Move row {row} down', { row: i + 1 })}
                    onClick={() => move(i, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="rounded-md px-1.5 py-1.5 text-red-800 hover:bg-red-50"
                    aria-label={t('Remove row {row}', { row: i + 1 })}
                    onClick={() => {
                      setRows((rs) => rs.filter((x) => x.key !== r.key));
                      setDirty(true);
                    }}
                  >
                    ✕
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="text-muted">{t('No ingredients yet.')}</p>}
      <div className="flex flex-wrap items-center gap-3">
        {editable && (
          <>
            <button
              type="button"
              className={buttonClass('secondary')}
              onClick={() => {
                setRows((rs) => [...rs, toRow({})]);
                setDirty(true);
              }}
            >
              {t('Add ingredient')}
            </button>
            <label
              className={`${buttonClass('secondary')} relative cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-plum-600`}
            >
              {t('Import CSV')}
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={(e) => {
                  void onImport(e.target.files?.[0]);
                  e.target.value = ''; // the same file can be chosen again after it was corrected
                }}
              />
            </label>
          </>
        )}
        <span className="px-1 font-semibold" data-testid="concentration-total">
          {t('Total {percent}%', { percent })}
        </span>
      </div>
      {editable && (
        <>
          <p className="max-w-[70ch] text-sm text-muted">
            {t(
              'A CSV file needs a header row with “INCI name”. It can also have “Trade name”, “CAS no”, “Concentration”, “Function” and “Supplier”. Nothing is stored until you save.',
            )}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={pending || !dirty || status?.kind === 'conflict'}
              onClick={save}
              className={buttonClass()}
            >
              {pending ? t('Saving…') : t('Save ingredients')}
            </button>
            {dirty && <span className="text-muted">{t('Unsaved changes')}</span>}
          </div>
        </>
      )}
      {status && (
        <p
          role={status.kind === 'ok' ? 'status' : 'alert'}
          className={status.kind === 'ok' ? 'text-sage-800' : 'text-red-700'}
        >
          {status.text}
          {status.kind === 'conflict' && (
            <button type="button" className="ml-2 underline" onClick={() => window.location.reload()}>
              {t('Reload')}
            </button>
          )}
        </p>
      )}
    </section>
  );
}

/** A table cell with its own small label while the rows are shown as a grid. */
function Cell({ label, className, children }: { label: string; className: string; children: ReactNode }) {
  return (
    <td
      role="cell"
      className={`flex min-w-0 flex-col gap-1 @4xl:table-cell @4xl:px-1 @4xl:py-1.5 @4xl:align-top ${className}`}
    >
      <span aria-hidden="true" className="text-[0.8125rem] text-muted @4xl:hidden">
        {label}
      </span>
      {children}
    </td>
  );
}
