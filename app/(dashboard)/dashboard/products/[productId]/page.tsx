import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/forms/action-form';
import { CpsrNote, StatusBadges } from '@/components/pif/status-badges';
import { Badge, Button, Field, Input, PageTitle, ReadOnlyNotice, Select, Textarea } from '@/components/ui/form';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { currentOrg } from '@/lib/pif/context';
import { MARKET_LABEL, type Market } from '@/lib/pif/next-step';
import { productAllowance } from '@/lib/plans/allowance';
import { addScent, createFormulation, detachScent, setProductArchived, updateProduct } from '../../_actions/products';
import { createLabel } from '../../_actions/labels';
import { createPifRecord } from '../../_actions/pif';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Product') };
}

export default async function ProductPage({ params }: PageProps<'/dashboard/products/[productId]'>) {
  const { productId } = await params;
  const { org, user, canEdit } = await currentOrg();
  if (!/^[0-9a-f-]{36}$/.test(productId)) notFound();
  const t = await getT();
  const db = await userClient();
  const [
    { data: p },
    { data: formulations },
    { data: records },
    { data: labels, error: labelsError },
    family,
    allowance,
  ] = await Promise.all([
    db.from('products').select('*').eq('id', productId).eq('organisation_id', org.organisationId).maybeSingle(),
    db
      .from('product_formulations')
      .select('id, version_no, version_label, status, updated_at, ingredients(count)')
      .eq('product_id', productId)
      .eq('organisation_id', org.organisationId)
      .order('version_no', { ascending: false }),
    db
      .from('pif_records')
      .select('id, market, lifecycle_status, documentation_status, cpsr_status, updated_at')
      .eq('product_id', productId)
      .eq('organisation_id', org.organisationId)
      .order('created_at'),
    db
      .from('product_labels')
      .select('id, name, shape, width_mm, height_mm, finished_at')
      .eq('product_id', productId)
      .eq('organisation_id', org.organisationId)
      .order('created_at'),
    db
      .from('products')
      .select('id, name, archived_at')
      .eq('scent_of', productId)
      .eq('organisation_id', org.organisationId)
      .order('name'),
    productAllowance(org.organisationId, user.id, productId).catch(() => null),
  ]);
  if (!p) notFound();
  // Scents count together only on a paid plan; nothing is said about counting while the limits are off.
  const together = !!allowance?.enforced && allowance.plan !== 'free';
  const main = p.scent_of
    ? (
        await db
          .from('products')
          .select('name')
          .match({ id: p.scent_of, organisation_id: org.organisationId })
          .maybeSingle()
      ).data
    : null;
  const fl = (formulations ?? []) as unknown as {
    id: string;
    version_no: number;
    version_label: string | null;
    status: string;
    ingredients: { count: number }[];
  }[];
  const rowClass =
    'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line py-3.5 last:border-b-0';
  const linkClass = 'font-semibold wrap-anywhere text-plum-900 underline-offset-4 hover:underline';

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        breadcrumbs={[{ label: t('Products'), href: '/dashboard/products' }, { label: p.name }]}
        description={[p.category, p.brand].filter(Boolean).join(', ') || undefined}
        meta={p.archived_at ? <Badge>{t('Archived')}</Badge> : undefined}
      >
        {p.name}
      </PageTitle>
      {!canEdit && <ReadOnlyNotice />}
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <section aria-labelledby="details-title" className="card flex min-w-0 flex-col gap-4">
          <h2 id="details-title" className="text-lg">
            {t('Product details')}
          </h2>
          <ActionForm action={updateProduct} className="grid gap-x-5 gap-y-4 sm:grid-cols-2" testId="product-form">
            <input type="hidden" name="id" value={p.id} />
            <input type="hidden" name="revision" value={p.revision} />
            <div className="sm:col-span-2">
              <Field label={t('Product name')}>
                <Input name="name" defaultValue={p.name} required maxLength={200} disabled={!canEdit} />
              </Field>
            </div>
            <Field label={t('Brand')}>
              <Input name="brand" defaultValue={p.brand ?? ''} maxLength={200} disabled={!canEdit} />
            </Field>
            <Field label={t('Category')}>
              <Input name="category" defaultValue={p.category ?? ''} maxLength={100} disabled={!canEdit} />
            </Field>
            <div className="sm:col-span-2">
              <Field label={t('Product type')}>
                <Input name="product_type" defaultValue={p.product_type ?? ''} maxLength={100} disabled={!canEdit} />
              </Field>
            </div>
            <Field label={t('Intended purpose')}>
              <Textarea
                name="intended_purpose"
                rows={4}
                defaultValue={p.intended_purpose ?? ''}
                maxLength={2000}
                disabled={!canEdit}
              />
            </Field>
            <Field label={t('Description')}>
              <Textarea
                name="description"
                rows={4}
                defaultValue={p.description ?? ''}
                maxLength={5000}
                disabled={!canEdit}
              />
            </Field>
            {canEdit && (
              <div className="sm:col-span-2">
                <Button>{t('Save product')}</Button>
              </div>
            )}
          </ActionForm>
          {canEdit && (
            <ActionForm action={setProductArchived}>
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="revision" value={p.revision} />
              <input type="hidden" name="archive" value={p.archived_at ? '0' : '1'} />
              <div>
                <Button variant="secondary">{p.archived_at ? t('Restore product') : t('Archive product')}</Button>
              </div>
            </ActionForm>
          )}
        </section>

        <div className="flex min-w-0 flex-col gap-6">
          <section id="scents" aria-labelledby="scents-title" className="card flex scroll-mt-6 flex-col gap-3">
            <h2 id="scents-title" className="text-lg">
              {t('Scents')}
            </h2>
            {p.scent_of ? (
              <>
                <p>
                  <Link href={`/dashboard/products/${p.scent_of}`} className={linkClass}>
                    {t('Scent of {product}', { product: main?.name ?? '' })}
                  </Link>
                </p>
                <p className="text-muted">
                  {together
                    ? t(
                        'It has its own formula, PIF and label, and counts together with its main product as one product.',
                      )
                    : t('It has its own formula, PIF and label.')}
                </p>
                {canEdit && (
                  <ActionForm action={detachScent} testId="detach-scent">
                    <input type="hidden" name="id" value={p.id} />
                    <div>
                      <Button variant="secondary">{t('Make it a separate product')}</Button>
                    </div>
                  </ActionForm>
                )}
              </>
            ) : (
              <>
                <p className="text-muted">
                  {together
                    ? t(
                        'Do you sell this product in other scents? Add each one here. It starts with a copy of this product’s details and formula, and all scents count together as one product.',
                      )
                    : t(
                        'Do you sell this product in other scents? Add each one here. It starts with a copy of this product’s details and formula.',
                      )}
                </p>
                {family.error && (
                  <p role="alert" className="text-red-700">
                    {t('The scents could not be loaded. Please try again.')}
                  </p>
                )}
                {!!family.data?.length && (
                  <ul className="border-t border-line" data-testid="product-scents">
                    {family.data.map((s) => (
                      <li key={s.id} className={rowClass}>
                        <Link href={`/dashboard/products/${s.id}`} className={linkClass}>
                          {s.name}
                        </Link>
                        {s.archived_at && <Badge>{t('Archived')}</Badge>}
                      </li>
                    ))}
                  </ul>
                )}
                {canEdit && !p.archived_at && (
                  <ActionForm action={addScent} className="mt-2 flex flex-wrap items-end gap-3" testId="new-scent">
                    <input type="hidden" name="product_id" value={p.id} />
                    <div className="w-full max-w-72">
                      <Field label={t('Full name with the scent')}>
                        <Input name="name" required maxLength={200} placeholder={t('For example: Lavender Soap')} />
                      </Field>
                    </div>
                    <Button variant="secondary">{t('Add a scent')}</Button>
                  </ActionForm>
                )}
              </>
            )}
          </section>

          <section id="pifs" aria-labelledby="pifs-title" className="card flex scroll-mt-6 flex-col gap-3">
            <h2 id="pifs-title" className="text-lg">
              PIFs
            </h2>
            {(records ?? []).length === 0 && <p className="text-muted">{t('No PIF has been started yet.')}</p>}
            {(records ?? []).length > 0 && (
              <ul className="border-t border-line" data-testid="product-pifs">
                {(records ?? []).map((r) => (
                  <li key={r.id} className={rowClass}>
                    <Link href={`/dashboard/pifs/${r.id}/1`} className={linkClass}>
                      {t(MARKET_LABEL[r.market as Market])}
                    </Link>
                    <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <CpsrNote status={r.cpsr_status} />
                      <StatusBadges {...r} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <ActionForm action={createPifRecord} className="mt-2 flex flex-wrap items-end gap-3" testId="new-pif">
                <input type="hidden" name="product_id" value={p.id} />
                <Field label={t('Market')}>
                  <Select name="market" defaultValue="GB">
                    {(Object.keys(MARKET_LABEL) as Market[]).map((m) => (
                      <option key={m} value={m}>
                        {t(MARKET_LABEL[m])}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button variant="secondary">{t('Start a PIF')}</Button>
              </ActionForm>
            )}
          </section>

          <section
            id="formulations"
            aria-labelledby="formulations-title"
            className="card flex scroll-mt-6 flex-col gap-3"
          >
            <h2 id="formulations-title" className="text-lg">
              {t('Formulations')}
            </h2>
            {fl.length === 0 && <p className="text-muted">{t('No formulation yet.')}</p>}
            {fl.length > 0 && (
              <ul className="border-t border-line" data-testid="formulations">
                {fl.map((f) => (
                  <li key={f.id} className={rowClass}>
                    <span className="flex min-w-0 flex-col">
                      <Link href={`/dashboard/products/${p.id}/formulations/${f.id}`} className={linkClass}>
                        {t('Version {number}', { number: f.version_no })}
                      </Link>
                      {f.version_label && <span className="wrap-anywhere text-muted">{f.version_label}</span>}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted">
                      <span>{t.n(f.ingredients[0]?.count ?? 0, '{count} ingredient', '{count} ingredients')}</span>
                      <Badge>{f.status === 'locked' ? t('Locked') : t('Draft')}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <ActionForm
                action={createFormulation}
                className="mt-2 flex flex-wrap items-end gap-3"
                testId="new-formulation"
              >
                <input type="hidden" name="product_id" value={p.id} />
                <Field label={t('Version label (optional)')}>
                  <Input name="label" maxLength={50} placeholder={t('For example: batch trial 2')} />
                </Field>
                {fl.length > 0 && (
                  <Field label={t('Start from')}>
                    <Select name="copy_from" defaultValue="">
                      <option value="">{t('An empty list')}</option>
                      {fl.map((f) => (
                        <option key={f.id} value={f.id}>
                          {t('A copy of version {number}', { number: f.version_no })}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                <Button variant="secondary">{t('New formulation version')}</Button>
              </ActionForm>
            )}
          </section>

          <section id="labels" aria-labelledby="labels-title" className="card flex scroll-mt-6 flex-col gap-3">
            <h2 id="labels-title" className="text-lg">
              {t('Labels')}
            </h2>
            {labelsError && (
              <p role="alert" className="text-red-700">
                {t('The labels could not be loaded. Please try again.')}
              </p>
            )}
            {labels?.length === 0 && (
              <p className="text-muted">
                {t('No label yet. Make a label for Great Britain from this product’s details and formula.')}
              </p>
            )}
            {!!labels?.length && (
              <ul className="border-t border-line" data-testid="product-labels">
                {labels.map((l) => (
                  <li key={l.id} className={rowClass}>
                    <Link href={`/dashboard/products/${p.id}/labels/${l.id}`} className={linkClass}>
                      {l.name}
                    </Link>
                    <span className="text-muted">
                      {l.shape === 'round'
                        ? t('Round, {width} mm', { width: l.width_mm })
                        : t('{width} × {height} mm', { width: l.width_mm, height: l.height_mm })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <ActionForm action={createLabel} className="mt-2 flex flex-wrap items-end gap-3" testId="new-label">
                <input type="hidden" name="product_id" value={p.id} />
                <Field label={t('Label name')}>
                  <Input name="name" required maxLength={80} placeholder={t('For example: 50 ml jar')} />
                </Field>
                <Button variant="secondary">{t('Make a label')}</Button>
              </ActionForm>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
