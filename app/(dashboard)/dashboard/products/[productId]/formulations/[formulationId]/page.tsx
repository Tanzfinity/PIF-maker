import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/forms/action-form';
import { IngredientEditor } from '@/components/pif/ingredient-editor';
import { Badge, Button, Field, Input, PageTitle, ReadOnlyNotice, Textarea } from '@/components/ui/form';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { currentOrg } from '@/lib/pif/context';
import type { IngredientRow } from '@/lib/pif/records';
import { updateFormulationDetails } from '../../../../_actions/products';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Formulation') };
}

export default async function FormulationPage({
  params,
}: PageProps<'/dashboard/products/[productId]/formulations/[formulationId]'>) {
  const { productId, formulationId } = await params;
  const uuid = /^[0-9a-f-]{36}$/;
  if (!uuid.test(productId) || !uuid.test(formulationId)) notFound();
  const { org, canEdit } = await currentOrg();
  const t = await getT();
  const db = await userClient();
  const [{ data: f }, { data: ingredients }] = await Promise.all([
    db
      .from('product_formulations')
      .select('id, version_no, version_label, notes, status, revision, products(name)')
      .eq('id', formulationId)
      .eq('product_id', productId)
      .eq('organisation_id', org.organisationId)
      .maybeSingle(),
    db
      .from('ingredients')
      .select(
        'id, position, trade_name, inci_name, cas_no, concentration_value, concentration_unit, concentration_original, function, supplier_name',
      )
      .eq('formulation_id', formulationId)
      .eq('organisation_id', org.organisationId)
      .order('position'),
  ]);
  if (!f) notFound();
  const editable = canEdit && f.status === 'draft';
  const productName = (f.products as unknown as { name: string } | null)?.name ?? '';
  const title = t('Formulation version {number}', { number: f.version_no });
  return (
    <div className="flex flex-col gap-9">
      <PageTitle
        breadcrumbs={[
          { label: t('Products'), href: '/dashboard/products' },
          { label: productName || t('Product'), href: `/dashboard/products/${productId}` },
          { label: title },
        ]}
        meta={
          <Badge tone={f.status === 'locked' ? 'neutral' : 'accent'}>
            {f.status === 'locked' ? t('Locked') : t('Draft')}
          </Badge>
        }
        description={f.version_label ?? undefined}
      >
        {title}
      </PageTitle>
      {!canEdit && <ReadOnlyNotice />}
      {f.status === 'locked' && (
        <p role="note" className="text-muted">
          {t('This version is locked because a generated PIF uses it. Create a new version to make changes.')}
        </p>
      )}
      <IngredientEditor
        formulationId={f.id}
        revision={f.revision}
        initial={(ingredients ?? []) as IngredientRow[]}
        editable={editable}
      />
      <section
        aria-labelledby="version-details-title"
        className="flex max-w-3xl flex-col gap-4 border-t border-line pt-8"
      >
        <h2 id="version-details-title" className="text-xl">
          {t('Version details')}
        </h2>
        <ActionForm action={updateFormulationDetails} className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
          <input type="hidden" name="id" value={f.id} />
          <input type="hidden" name="revision" value={f.revision} />
          <Field label={t('Version label')}>
            <Input name="version_label" defaultValue={f.version_label ?? ''} maxLength={50} disabled={!canEdit} />
          </Field>
          <Field label={t('Notes')}>
            <Textarea name="notes" rows={2} defaultValue={f.notes ?? ''} maxLength={5000} disabled={!canEdit} />
          </Field>
          {canEdit && (
            <div className="sm:col-span-2">
              <Button variant="secondary">{t('Save details')}</Button>
            </div>
          )}
        </ActionForm>
      </section>
    </div>
  );
}
