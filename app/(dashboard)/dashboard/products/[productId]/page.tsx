import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, Field, Input, PageTitle, ReadOnlyNotice, Select, Textarea } from '@/components/ui/form';
import { PrototypeImage, ProductThumbnail, prototypeImageryEnabled } from '@/components/ui/prototype-image';
import { TabLinks } from '@/components/ui/tabs';
import { StatusBadges } from '@/components/pif/status-badges';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import { createFormulation, setProductArchived, updateProduct } from '../../_actions/products';
import { createPifRecord } from '../../_actions/pif';

export const metadata: Metadata = { title: 'Product' };

export default async function ProductPage({ params }: PageProps<'/dashboard/products/[productId]'>) {
  const { productId } = await params;
  const { org, canEdit } = await currentOrg();
  if (!/^[0-9a-f-]{36}$/.test(productId)) notFound();
  const db = await userClient();
  const [{ data: p }, { data: formulations }, { data: records }] = await Promise.all([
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
  ]);
  if (!p) notFound();
  const fl = (formulations ?? []) as unknown as {
    id: string;
    version_no: number;
    version_label: string | null;
    status: string;
    ingredients: { count: number }[];
  }[];
  const photo = prototypeImageryEnabled();
  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageTitle
        breadcrumbs={[{ label: 'Products', href: '/dashboard/products' }, { label: p.name }]}
        description={[p.category, p.brand].filter(Boolean).join(' · ') || 'Product'}
        meta={p.archived_at ? <Badge>Archived</Badge> : undefined}
      >
        {p.name}
      </PageTitle>
      <TabLinks
        label="Sections on this page"
        items={[
          { label: 'Overview', href: '#overview' },
          { label: 'PIFs', href: '#pifs' },
          { label: 'Formulations', href: '#formulations' },
        ]}
      />
      {!canEdit && <ReadOnlyNotice />}
      <div
        id="overview"
        className={`grid scroll-mt-6 gap-6 ${photo ? 'lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]' : ''}`}
      >
        {photo && (
          <PrototypeImage
            name="product"
            className="aspect-[4/5] w-full max-w-sm rounded-lg border border-line lg:max-w-none lg:self-start"
            sizes="(min-width: 1024px) 20rem, 100vw"
          />
        )}
        <Card title="Product details">
          <ActionForm action={updateProduct} className="grid gap-3 sm:grid-cols-2" testId="product-form">
            <input type="hidden" name="id" value={p.id} />
            <input type="hidden" name="revision" value={p.revision} />
            <Field label="Product name">
              <Input name="name" defaultValue={p.name} required maxLength={200} disabled={!canEdit} />
            </Field>
            <Field label="Brand">
              <Input name="brand" defaultValue={p.brand ?? ''} maxLength={200} disabled={!canEdit} />
            </Field>
            <Field label="Category">
              <Input name="category" defaultValue={p.category ?? ''} maxLength={100} disabled={!canEdit} />
            </Field>
            <Field label="Product type">
              <Input name="product_type" defaultValue={p.product_type ?? ''} maxLength={100} disabled={!canEdit} />
            </Field>
            <Field label="Intended purpose">
              <Textarea
                name="intended_purpose"
                rows={3}
                defaultValue={p.intended_purpose ?? ''}
                maxLength={2000}
                disabled={!canEdit}
              />
            </Field>
            <Field label="Description">
              <Textarea
                name="description"
                rows={3}
                defaultValue={p.description ?? ''}
                maxLength={5000}
                disabled={!canEdit}
              />
            </Field>
            {canEdit && (
              <div className="sm:col-span-2">
                <Button>Save product</Button>
              </div>
            )}
          </ActionForm>
          {canEdit && (
            <ActionForm action={setProductArchived} className="mt-3">
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="revision" value={p.revision} />
              <input type="hidden" name="archive" value={p.archived_at ? '0' : '1'} />
              <Button variant="secondary">{p.archived_at ? 'Restore product' : 'Archive product'}</Button>
            </ActionForm>
          )}
        </Card>
      </div>

      <Card title="PIF status" id="pifs" className="scroll-mt-6">
        <ul className="flex flex-col gap-2 text-sm" data-testid="product-pifs">
          {(records ?? []).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2">
              <span className="flex items-center gap-3">
                <ProductThumbnail />
                <Link href={`/dashboard/pifs/${r.id}/1`} className="font-medium text-plum-900 hover:underline">
                  {r.market} PIF
                </Link>
              </span>
              <StatusBadges {...r} />
            </li>
          ))}
          {(records ?? []).length === 0 && <li className="text-muted">No PIF started.</li>}
        </ul>
        {canEdit && (
          <ActionForm action={createPifRecord} className="mt-4 flex items-end gap-3" testId="new-pif">
            <input type="hidden" name="product_id" value={p.id} />
            <Field label="Market">
              <Select name="market" defaultValue="GB">
                <option value="GB">Great Britain</option>
                <option value="NI">Northern Ireland</option>
                <option value="EU">European Union</option>
              </Select>
            </Field>
            <Button>Start a PIF</Button>
          </ActionForm>
        )}
      </Card>

      <Card title="Formulations" id="formulations" className="scroll-mt-6">
        <ul className="flex flex-col gap-2 text-sm" data-testid="formulations">
          {fl.map((f) => (
            <li key={f.id} className="flex items-center justify-between border-b border-line py-2">
              <Link href={`/dashboard/products/${p.id}/formulations/${f.id}`} className="font-medium hover:underline">
                Version {f.version_no}
                {f.version_label ? ` — ${f.version_label}` : ''}
              </Link>
              <span className="text-muted">
                {f.ingredients[0]?.count ?? 0} ingredients · {f.status === 'locked' ? 'Locked' : 'Draft'}
              </span>
            </li>
          ))}
          {fl.length === 0 && <li className="text-muted">No formulation yet.</li>}
        </ul>
        {canEdit && (
          <ActionForm
            action={createFormulation}
            className="mt-4 flex flex-wrap items-end gap-3"
            testId="new-formulation"
          >
            <input type="hidden" name="product_id" value={p.id} />
            <Field label="Version label (optional)">
              <Input name="label" maxLength={50} placeholder="e.g. Batch trial 2" />
            </Field>
            {fl.length > 0 && (
              <Field label="Start from">
                <Select name="copy_from" defaultValue="">
                  <option value="">An empty list</option>
                  {fl.map((f) => (
                    <option key={f.id} value={f.id}>
                      A copy of version {f.version_no}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Button>New formulation version</Button>
          </ActionForm>
        )}
      </Card>
    </div>
  );
}
