import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, Field, Input, PageTitle, ReadOnlyNotice } from '@/components/ui/form';
import { ButtonLink } from '@/components/ui/button-link';
import { PlusIcon } from '@/components/ui/icons';
import { ProductThumbnail } from '@/components/ui/prototype-image';
import { DataTableCard, MobileCard, Table, Td, Th } from '@/components/ui/table';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import { createProduct } from '../_actions/products';

export const metadata: Metadata = { title: 'Products' };

export default async function ProductsPage() {
  const { org, canEdit } = await currentOrg();
  const db = await userClient();
  const { data } = await db
    .from('products')
    .select('id, name, brand, category, archived_at, product_formulations(count), pif_records(count)')
    .eq('organisation_id', org.organisationId)
    .order('archived_at', { nullsFirst: true })
    .order('name');
  const products = (data ?? []) as unknown as {
    id: string;
    name: string;
    brand: string | null;
    category: string | null;
    archived_at: string | null;
    product_formulations: { count: number }[];
    pif_records: { count: number }[];
  }[];
  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <PageTitle
        description="Manage your cosmetic products, their formulation versions and ingredients."
        actions={
          canEdit && (
            <ButtonLink href="#add-product">
              <PlusIcon className="h-4 w-4" />
              Add product
            </ButtonLink>
          )
        }
      >
        Products
      </PageTitle>
      {!canEdit && <ReadOnlyNotice />}
      <DataTableCard className="hidden md:block">
        <Table flush data-testid="products-table" label="Products">
          <thead>
            <tr>
              <Th>Product</Th>
              <Th>Brand</Th>
              <Th>Category</Th>
              <Th>Formulations</Th>
              <Th>PIFs</Th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.id} className="hover:bg-canvas/50">
                <Td className="align-middle">
                  <div className="flex items-center gap-3">
                    <ProductThumbnail />
                    <div className="flex flex-col gap-0.5">
                      <Link
                        href={`/dashboard/products/${p.id}`}
                        className="font-medium text-plum-900 underline-offset-2 hover:underline"
                      >
                        {p.name}
                      </Link>
                      {p.archived_at && (
                        <span>
                          <Badge>Archived</Badge>
                        </span>
                      )}
                    </div>
                  </div>
                </Td>
                <Td className="align-middle">{p.brand ?? '—'}</Td>
                <Td className="align-middle">{p.category ?? '—'}</Td>
                <Td className="align-middle">{p.product_formulations[0]?.count ?? 0}</Td>
                <Td className="align-middle">{p.pif_records[0]?.count ?? 0}</Td>
              </tr>
            ))}
            {products.length === 0 && (
              <tr>
                <td colSpan={5} className="px-5 py-6 text-muted">
                  No products yet.
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      </DataTableCard>
      {/* Small screens: the same rows as cards. */}
      <ul className="flex flex-col gap-3 md:hidden" aria-label="Products">
        {products.map((p) => (
          <MobileCard key={p.id}>
            <div className="flex items-center gap-3">
              <ProductThumbnail />
              <div className="flex min-w-0 flex-col gap-0.5">
                <Link href={`/dashboard/products/${p.id}`} className="font-medium text-plum-900 hover:underline">
                  {p.name}
                </Link>
                <span className="text-xs text-muted">
                  {[p.brand, p.category].filter(Boolean).join(' · ') || 'No brand or category'}
                </span>
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <div>
                <dt className="text-xs text-muted">Formulations</dt>
                <dd>{p.product_formulations[0]?.count ?? 0}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">PIFs</dt>
                <dd>{p.pif_records[0]?.count ?? 0}</dd>
              </div>
            </dl>
            {p.archived_at && (
              <span>
                <Badge>Archived</Badge>
              </span>
            )}
          </MobileCard>
        ))}
        {products.length === 0 && <li className="text-sm text-muted">No products yet.</li>}
      </ul>
      {canEdit && (
        <Card title="Add a product" className="scroll-mt-6" id="add-product">
          <ActionForm action={createProduct} className="grid gap-3 sm:grid-cols-2" testId="new-product">
            <Field label="Product name">
              <Input name="name" required maxLength={200} />
            </Field>
            <Field label="Brand">
              <Input name="brand" maxLength={200} />
            </Field>
            <Field label="Category" hint="For example: face cream, shampoo, lip balm.">
              <Input name="category" maxLength={100} />
            </Field>
            <Field label="Product type" hint="For example: leave-on or rinse-off.">
              <Input name="product_type" maxLength={100} />
            </Field>
            <div className="sm:col-span-2">
              <Button>Add product</Button>
            </div>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
