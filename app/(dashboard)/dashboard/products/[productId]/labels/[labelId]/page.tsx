import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { ActionForm } from '@/components/forms/action-form';
import { LabelPreview } from '@/components/labels/label-preview';
import { ShowWhen } from '@/components/labels/show-when';
import { Button, Field, Input, PageTitle, ReadOnlyNotice, Select, Textarea, buttonClass } from '@/components/ui/form';
import { userClient } from '@/lib/database/server';
import { intlLocale } from '@/lib/i18n/locales';
import { getT } from '@/lib/i18n/server';
import { labelMark } from '@/lib/labels/finish';
import { CHECK_TEXT, checkLabel, formulaMark, ingredientList, SIZE } from '@/lib/labels/label';
import { loadLabel } from '@/lib/labels/load';
import { renderLabel } from '@/lib/labels/template';
import { currentOrg } from '@/lib/pif/context';
import { productAllowance } from '@/lib/plans/allowance';
import { deleteLabel, finishLabel, saveLabel } from '../../../../_actions/labels';

/** The fonts of the PDF, so that the preview breaks its lines in the same places. */
const labelFont = localFont({
  src: [
    { path: '../../../../../../../templates/pif/fonts/Inter-Regular.woff2', weight: '400' },
    { path: '../../../../../../../templates/pif/fonts/Inter-SemiBold.woff2', weight: '600' },
    { path: '../../../../../../../templates/pif/fonts/Inter-Bold.woff2', weight: '700' },
  ],
  variable: '--label-font',
  adjustFontFallback: false,
  preload: false,
});

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Label') };
}

const PROBLEM: Record<string, string> = {
  /* i18n */
  size: 'The text does not fit, so no PDF was made. Make the label larger or shorten the text.',
  limit: 'Too many requests. Please wait a little and try again.',
  failed: 'The PDF could not be made. Please try again.',
};

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-4 border-t border-line-strong pt-5">
      <legend className="float-left mb-4 w-full text-lg font-semibold text-plum-900">{title}</legend>
      {children}
    </fieldset>
  );
}

function Tick({ name, on, disabled, children }: { name: string; on: boolean; disabled: boolean; children: ReactNode }) {
  return (
    <label className="flex items-start gap-3 text-[0.9375rem]">
      <input
        key={String(on)}
        type="checkbox"
        name={name}
        defaultChecked={on}
        disabled={disabled}
        className="mt-1 size-4 shrink-0 accent-plum-700"
      />
      <span>{children}</span>
    </label>
  );
}

export default async function LabelPage({
  params,
  searchParams,
}: PageProps<'/dashboard/products/[productId]/labels/[labelId]'>) {
  const { productId, labelId } = await params;
  const { org, user, canEdit } = await currentOrg();
  const label = await loadLabel(await userClient(), org.organisationId, productId, labelId);
  if (!label) notFound();
  const t = await getT();
  const { problem } = await searchParams;
  const { row, product, input, size, state } = label;
  const d = input.details;
  const off = !canEdit;
  // A box ticked for an earlier state of the formula is shown empty again.
  const mark = formulaMark(input.formula);
  const current = d.confirmed_for === mark;
  const checks = checkLabel(input);
  const open = checks.filter((c) => !c.done).length;
  const fragrance = ingredientList(input.formula ?? [], '').hasFragrance;
  const allowance =
    canEdit && state !== 'finished'
      ? await productAllowance(org.organisationId, user.id, productId).catch(() => null)
      : null;
  const counts = () => {
    if (!allowance?.enforced) return null;
    const { plan, limit, labels, products, has_place } = allowance;
    if (plan === 'free')
      return row.finished_at
        ? t('This label was already counted, so finishing it again uses nothing.')
        : t('This uses 1 of your {limit} free labels. You have {left} left. Later changes do not count again.', {
            limit,
            left: Math.max(0, limit - labels),
          });
    return has_place
      ? t('This product was already counted, so this label uses no other place.')
      : t(
          'This is the first thing you finish for this product, so it uses 1 of your {limit} places. You have {left} left. Its scents, its PIFs and later changes use no other place.',
          { limit, left: Math.max(0, limit - products) },
        );
  };
  const people = label.people.filter((p) => !p.archived_at || p.id === row.responsible_person_id);

  return (
    <div className={`flex flex-col gap-8 ${labelFont.variable}`}>
      <PageTitle
        breadcrumbs={[
          { label: t('Products'), href: '/dashboard/products' },
          { label: product.name, href: `/dashboard/products/${productId}` },
          { label: row.name },
        ]}
        description={t('Label for Great Britain. The text on the label is in English.')}
      >
        {row.name}
      </PageTitle>
      {off && <ReadOnlyNotice />}
      {typeof problem === 'string' && Object.hasOwn(PROBLEM, problem) && (
        <p role="alert" className="rounded-lg border border-red-700/30 bg-red-50 p-4 text-red-900">
          {t(PROBLEM[problem])}
        </p>
      )}
      <div className="grid gap-x-14 gap-y-12 xl:grid-cols-2">
        <ActionForm action={saveLabel} className="flex min-w-0 flex-col gap-8" testId="label-form">
          <input type="hidden" name="id" value={row.id} />
          <input type="hidden" name="product_id" value={productId} />
          <input type="hidden" name="revision" value={row.revision} />
          <input type="hidden" name="confirmed_for" value={mark} />

          <Group title={t('Label and size')}>
            <Field label={t('Label name')} hint={t('Only you see this, for example “50 ml jar”.')}>
              <Input name="name" defaultValue={row.name} required maxLength={80} disabled={off} />
            </Field>
            <div className="grid items-end gap-4 sm:grid-cols-3">
              <Field label={t('Shape')}>
                <Select key={row.shape} name="shape" defaultValue={row.shape} disabled={off}>
                  <option value="rectangle">{t('Rectangle')}</option>
                  <option value="round">{t('Round')}</option>
                </Select>
              </Field>
              <Field label={t('Width or diameter (mm)')}>
                <Input
                  name="width_mm"
                  type="number"
                  step="0.1"
                  min={SIZE.width[0]}
                  max={SIZE.width[1]}
                  required
                  defaultValue={size.width}
                  disabled={off}
                />
              </Field>
              <ShowWhen name="shape" is="rectangle" now={row.shape}>
                <Field label={t('Height (mm)')}>
                  <Input
                    name="height_mm"
                    type="number"
                    step="0.1"
                    min={SIZE.height[0]}
                    max={SIZE.height[1]}
                    defaultValue={size.height}
                    disabled={off}
                  />
                </Field>
              </ShowWhen>
            </div>
          </Group>

          <Group title={t('Product')}>
            <Field
              label={t('What the product is for')}
              hint={t('A few words in English, for example “Face moisturiser”.')}
            >
              <Input name="function_text" defaultValue={d.function_text} maxLength={120} disabled={off} />
            </Field>
            <Tick name="function_clear" on={d.function_clear} disabled={off}>
              {t('The product name already makes this clear, so leave it out')}
            </Tick>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Contents')}>
                <Input
                  name="content_value"
                  type="number"
                  step="any"
                  min="0.01"
                  max="25000"
                  defaultValue={d.content_value ?? ''}
                  disabled={off}
                />
              </Field>
              <Field label={t('Unit')}>
                <Select key={d.content_unit} name="content_unit" defaultValue={d.content_unit} disabled={off}>
                  <option value="">{t('Choose')}</option>
                  <option value="g">g</option>
                  <option value="ml">ml</option>
                  <option value="kg">kg</option>
                  <option value="l">l</option>
                  <option value="not_needed">{t('Not needed: under 5 g or 5 ml, a free sample or single use')}</option>
                </Select>
              </Field>
            </div>
          </Group>

          <Group title={t('Ingredients')}>
            <Field
              label={t('Formula version')}
              hint={`${t('The list is put in order from the amounts in this formula.')} ${t('For a nanomaterial, write “(nano)” after its name in the formula.')}`}
            >
              <Select
                key={row.formulation_id}
                name="formulation_id"
                defaultValue={row.formulation_id ?? ''}
                disabled={off}
              >
                <option value="">{t('Choose')}</option>
                {label.formulas.map((f) => (
                  <option key={f.id} value={f.id}>
                    {[t('Version {number}', { number: f.version_no }), f.version_label].filter(Boolean).join(', ')}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label={t('Fragrance allergens to list')}
              hint={t(
                'Separate them with commas, for example: Limonene, Linalool. List each one above 0.001% in a product that stays on the skin, or above 0.01% in one that is rinsed off. Your fragrance supplier’s allergen sheet shows the amounts.',
              )}
            >
              <Textarea name="allergens" rows={2} defaultValue={d.allergens} maxLength={1500} disabled={off} />
            </Field>
            {fragrance && (
              <p className="text-sm text-amber-900">
                {t('This formula contains a fragrance or an oil, so it may contain allergens that must be listed.')}
              </p>
            )}
            <Tick name="allergens_checked" on={d.allergens_checked && current} disabled={off}>
              {t('I have checked the allergens, and this list is complete')}
            </Tick>
            <Tick name="ingredients_elsewhere" on={d.ingredients_elsewhere} disabled={off}>
              {t('Leave the ingredient list off this label, because it is on the outer box')}
            </Tick>
          </Group>

          <Group title={t('Safety information')}>
            <Field label={t('Directions')} hint={t('In English.')}>
              <Textarea name="directions" rows={3} defaultValue={d.directions} maxLength={1500} disabled={off} />
            </Field>
            <Field
              label={t('Warnings')}
              hint={t('In English. Copy the exact wording from Part B of your CPSR. Leave empty if it lists none.')}
            >
              <Textarea name="warnings" rows={3} defaultValue={d.warnings} maxLength={1500} disabled={off} />
            </Field>
            <Tick name="safety_checked" on={d.safety_checked && current} disabled={off}>
              {t('I have compared the warnings and directions with my CPSR')}
            </Tick>
          </Group>

          <Group title={t('How long it lasts')}>
            <Field label={t('Time limit')} hint={t('Your CPSR or stability test shows which one applies.')}>
              <Select key={d.durability} name="durability" defaultValue={d.durability} disabled={off}>
                <option value="">{t('Choose')}</option>
                <option value="opened">{t('Lasts more than 30 months: show months after opening')}</option>
                <option value="best_before">{t('Lasts 30 months or less: show a best before date')}</option>
                <option value="not_needed">{t('Not needed: single use, or it cannot be opened or spoil')}</option>
              </Select>
            </Field>
            <ShowWhen name="durability" is="opened" now={d.durability}>
              <Field label={t('Months after opening')}>
                <Input
                  name="opened_months"
                  type="number"
                  min="1"
                  max="60"
                  defaultValue={d.opened_months ?? ''}
                  disabled={off}
                />
              </Field>
            </ShowWhen>
            <ShowWhen name="durability" is="best_before" now={d.durability}>
              <Field label={t('Best before the end of')} hint={t('Year and month, for example 2028-11.')}>
                <Input
                  name="best_before"
                  type="month"
                  pattern="20\d\d-(0[1-9]|1[0-2])"
                  defaultValue={d.best_before}
                  disabled={off}
                />
              </Field>
            </ShowWhen>
          </Group>

          <Group title={t('Who is responsible, and where it is made')}>
            <Field
              label={t('Responsible Person')}
              hint={t('You can add people and addresses on the Organisation page.')}
            >
              <Select
                key={row.responsible_person_id}
                name="responsible_person_id"
                defaultValue={row.responsible_person_id ?? ''}
                disabled={off}
              >
                <option value="">{t('Choose')}</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('Where the product is made')}>
              <Select key={d.origin} name="origin" defaultValue={d.origin} disabled={off}>
                <option value="">{t('Choose')}</option>
                <option value="uk">{t('In the UK: nothing is added to the label')}</option>
                <option value="imported">{t('In another country')}</option>
              </Select>
            </Field>
            <ShowWhen name="origin" is="imported" now={d.origin}>
              <Field label={t('Country, in English')}>
                <Input name="origin_country" defaultValue={d.origin_country} maxLength={60} disabled={off} />
              </Field>
            </ShowWhen>
          </Group>

          <Group title={t('Batch number')}>
            <Field label={t('On the label')}>
              <Select key={d.batch} name="batch" defaultValue={d.batch} disabled={off}>
                <option value="">{t('Choose')}</option>
                <option value="space">{t('Leave a space to write or stamp it')}</option>
                <option value="printed">{t('Print this number')}</option>
              </Select>
            </Field>
            <ShowWhen name="batch" is="printed" now={d.batch}>
              <Field label={t('Number')}>
                <Input name="batch_code" defaultValue={d.batch_code} maxLength={40} disabled={off} />
              </Field>
            </ShowWhen>
          </Group>

          {canEdit && (
            <div>
              <Button>{t('Save and update preview')}</Button>
            </div>
          )}
        </ActionForm>

        <div className="flex min-w-0 flex-col gap-10">
          <section aria-labelledby="preview-title" className="flex flex-col gap-4">
            <h2 id="preview-title" className="text-xl">
              {t('Preview')}
            </h2>
            <LabelPreview
              html={renderLabel(input, size, state === 'finished')}
              width={size.width}
              height={size.height}
              round={size.shape === 'round'}
              fontClass={labelFont.variable}
              name={row.name}
            />
            <div>
              {/* A plain link: the answer is a file, or this page again with a message. */}
              <a className={buttonClass()} href={`/dashboard/products/${productId}/labels/${labelId}/pdf`}>
                {t('Download PDF')}
              </a>
            </div>
            <p className="text-sm text-muted">
              {state === 'finished'
                ? t('The PDF shows the saved label. Print it at 100%, not “fit to page”.')
                : t('The PDF shows the saved label. It is marked DRAFT until you finish the label.')}
            </p>
          </section>

          <section aria-labelledby="checks-title" className="flex flex-col gap-4" data-testid="label-checks">
            <h2 id="checks-title" className="text-xl">
              {t('Label checklist')}
            </h2>
            <p>
              {open > 0
                ? t.n(open, '{count} item still to do', '{count} items still to do')
                : t('Nothing is missing from this checklist.')}
            </p>
            <ul className="border-t border-line-strong">
              {checks.map((c) => (
                <li key={c.key} className="flex flex-col gap-1 border-b border-line py-3">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-4">
                    <span className="font-semibold">{t(CHECK_TEXT[c.key])}</span>
                    <span className={c.done ? 'text-sm text-sage-800' : 'text-sm font-semibold text-amber-900'}>
                      {c.done ? t('Filled in') : t('To do')}
                    </span>
                  </span>
                  {c.notes.map((n) => (
                    <span key={n.text} className="text-sm wrap-anywhere text-muted">
                      {t(CHECK_TEXT[n.text], { names: n.names ?? '' })}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted">
              {t(
                'This checklist looks at what is filled in. It does not decide whether the label meets the law. Your Responsible Person and safety assessor should check the final label.',
              )}
            </p>
          </section>

          <section aria-labelledby="finish-title" className="flex flex-col gap-3" data-testid="label-finish">
            <h2 id="finish-title" className="text-xl">
              {t('Finish the label')}
            </h2>
            {state === 'finished' ? (
              <p>
                {t('Finished on {date}. If you change something, it becomes a draft again until you finish it again.', {
                  date: new Intl.DateTimeFormat(intlLocale(t.locale), {
                    dateStyle: 'medium',
                    timeZone: 'Europe/London',
                  }).format(new Date(row.finished_at)),
                })}
              </p>
            ) : (
              state === 'changed' && (
                <p>{t('Something changed after you finished this label, so it is a draft again.')}</p>
              )
            )}
            {open > 0 && (
              <p className="text-muted">{t('You can finish it when nothing is missing from the checklist.')}</p>
            )}
            {canEdit && open === 0 && state !== 'finished' && (
              <ActionForm action={finishLabel} className="flex flex-col items-start gap-3" testId="finish-form">
                <input type="hidden" name="id" value={row.id} />
                <input type="hidden" name="product_id" value={productId} />
                <input type="hidden" name="revision" value={row.revision} />
                <input type="hidden" name="mark" value={labelMark(input, size)} />
                <p>{counts()}</p>
                <label className="flex items-start gap-3 text-[0.9375rem]">
                  <input type="checkbox" name="sure" required className="mt-1 size-4 shrink-0 accent-plum-700" />
                  <span>{t('I have checked the saved label in the preview, and I want to finish it')}</span>
                </label>
                <Button>{t('Finish label')}</Button>
              </ActionForm>
            )}
          </section>

          {canEdit && (
            <ActionForm action={deleteLabel} className="flex flex-col items-start gap-3 border-t border-line pt-5">
              <input type="hidden" name="id" value={row.id} />
              <input type="hidden" name="product_id" value={productId} />
              <label className="flex items-start gap-3 text-[0.9375rem]">
                <input type="checkbox" name="sure" required className="mt-1 size-4 shrink-0 accent-plum-700" />
                <span>{t('Delete this label. This cannot be undone.')}</span>
              </label>
              <Button variant="danger">{t('Delete label')}</Button>
            </ActionForm>
          )}
        </div>
      </div>
    </div>
  );
}
