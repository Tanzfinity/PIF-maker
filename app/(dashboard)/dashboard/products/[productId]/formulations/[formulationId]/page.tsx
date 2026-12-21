import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, Field, Input, PageTitle, ReadOnlyNotice, Textarea } from '@/components/ui/form';
import { ProductThumbnail } from '@/components/ui/prototype-image';
import { IngredientEditor } from '@/components/pif/ingredient-editor';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import type { IngredientRow } from '@/lib/pif/records';
import { updateFormulationDetails } from '../../../../_actions/products';

export const metadata: Metadata = { title: 'Formulation' };

export default async function FormulationPage({
  params,
}: PageProps<'/dashboard/products/[productId]/formulations/[formulationId]'>) {
  const { productId, formulationId } = await params;
  const uuid = /^[0-9a-f-]{36}$/;
  if (!uuid.test(productId) || !uuid.test(formulationId)) notFound();
  const { org, canEdit } = await currentOrg();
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
  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageTitle
        breadcrumbs={[
          { label: 'Products', href: '/dashboard/products' },
          { label: productName || 'Product', href: `/dashboard/products/${productId}` },
          { label: `Formulation version ${f.version_no}` },
        ]}
        leading={<ProductThumbnail size="md" />}
        meta={
          <Badge tone={f.status === 'locked' ? 'neutral' : 'accent'}>
            {f.status === 'locked' ? 'Locked' : 'Draft'}
          </Badge>
        }
        description="Enter each ingredient as it appears on your formula sheet. Original values are kept as typed."
      >
        Formulation version {f.version_no}
        {f.version_label ? ` — ${f.version_label}` : ''}
      </PageTitle>
      {!canEdit && <ReadOnlyNotice />}
      {f.status === 'locked' && (
        <p role="note" className="text-sm text-muted">
          This version is locked because a generated PIF uses it. Create a new version to make changes.
        </p>
      )}
      <Card title="Version details">
        <ActionForm action={updateFormulationDetails} className="grid gap-3 sm:grid-cols-2">
          <input type="hidden" name="id" value={f.id} />
          <input type="hidden" name="revision" value={f.revision} />
          <Field label="Version label">
            <Input name="version_label" defaultValue={f.version_label ?? ''} maxLength={50} disabled={!canEdit} />
          </Field>
          <Field label="Notes">
            <Textarea name="notes" rows={2} defaultValue={f.notes ?? ''} maxLength={5000} disabled={!canEdit} />
          </Field>
          {canEdit && (
            <div className="sm:col-span-2">
              <Button variant="secondary">Save details</Button>
            </div>
          )}
        </ActionForm>
      </Card>
      <IngredientEditor
        formulationId={f.id}
        revision={f.revision}
        initial={(ingredients ?? []) as IngredientRow[]}
        editable={editable}
      />
    </div>
  );
}
