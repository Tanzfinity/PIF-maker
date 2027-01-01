import type { ReactNode } from 'react';
import type { Translate } from '@/lib/i18n/translate';
import type { RecordBundle } from '@/lib/pif/records';

type Ingredient = NonNullable<RecordBundle['ingredients']>[number];

/** The ingredients of the selected formulation, as entered. Changed in the formulation editor, not here. */
export function FormulaTable({ t, ingredients }: { t: Translate; ingredients: Ingredient[] }) {
  const columns: [string, (i: Ingredient) => ReactNode][] = [
    [t('INCI name'), (i) => i.inci_name],
    [t('CAS number'), (i) => i.cas_no],
    [
      t('Concentration'),
      (i) =>
        i.concentration_original ??
        (i.concentration_value != null ? `${i.concentration_value}${i.concentration_unit ?? '%'}` : null),
    ],
    [t('Function'), (i) => i.function],
    [t('Supplier'), (i) => i.supplier_name],
  ];
  return (
    <table className="w-full text-left text-sm sm:text-[0.9375rem]">
      <thead className="hidden text-[0.8125rem] text-muted sm:table-header-group">
        <tr className="border-b border-line">
          {columns.map(([title]) => (
            <th key={title} scope="col" className="py-2 pr-4 font-medium">
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {ingredients.map((i) => (
          <tr key={i.id} className="block border-b border-line py-2.5 sm:table-row sm:py-0">
            {columns.map(([title, value], n) => (
              <td
                key={title}
                className={`flex gap-3 py-0.5 wrap-anywhere sm:table-cell sm:py-3 sm:pr-4 ${n ? '' : 'font-semibold'}`}
              >
                <span className={`w-28 shrink-0 font-normal text-muted sm:hidden ${n ? '' : 'hidden'}`}>{title}</span>
                {value(i) ?? <span className="text-muted">{t('Not entered')}</span>}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
