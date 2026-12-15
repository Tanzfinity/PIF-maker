import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/forms/action-form';
import { Button, Card, Field, Input, PageTitle, ReadOnlyNotice } from '@/components/ui/form';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import { createProduct } from '../_actions/products';

export const metadata: Metadata = { title: 'My Products' };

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
    <div className="flex max-w-4xl flex-col gap-6">
      <PageTitle description="Products, their formulation versions and ingredients.">My Products</PageTitle>
      {!canEdit && <ReadOnlyNotice />}
      <Card>
        <table className="w-full text-sm" data-testid="products-table">
          <thead className="text-left text-xs text-ink/60">
            <tr>
              <th className="py-2">Product</th>
              <th>Brand</th>
              <th>Category</th>
              <th>Formulations</th>
              <th>PIFs</th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.id} className="border-t border-ink/5">
                <td className="py-2">
                  <Link href={`/dashboard/products/${p.id}`} className="font-medium underline-offset-2 hover:underline">
                    {p.name}
                  </Link>
                  {p.archived_at && <span className="ml-2 text-xs text-ink/50">Archived</span>}
                </td>
                <td>{p.brand ?? '—'}</td>
                <td>{p.category ?? '—'}</td>
                <td>{p.product_formulations[0]?.count ?? 0}</td>
                <td>{p.pif_records[0]?.count ?? 0}</td>
              </tr>
            ))}
            {products.length === 0 && (
              <tr>
                <td colSpan={5} className="py-4 text-ink/60">
                  No products yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
      {canEdit && (
        <Card title="Add a product">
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
