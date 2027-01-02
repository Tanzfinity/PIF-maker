import type { Metadata } from 'next';
import Link from 'next/link';
import { ListSearch } from '@/components/dashboard/next-step-search';
import { ActionForm } from '@/components/forms/action-form';
import { ButtonLink } from '@/components/ui/button-link';
import { Badge, Button, Field, Input, PageTitle, ReadOnlyNotice } from '@/components/ui/form';
import { PlusIcon } from '@/components/ui/icons';
import { DataTableCard, Table, Td, Th } from '@/components/ui/table';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { currentOrg } from '@/lib/pif/context';
import { PlacesNote } from '@/components/dashboard/places-note';
import { containsFilter, searchText } from '@/lib/pif/search';
import { createProduct } from '../_actions/products';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Products') };
}

type Row = {
  id: string;
  name: string;
  brand: string | null;
  category: string | null;
  archived_at: string | null;
  scent_of: string | null;
  product_formulations: { count: number }[];
  pif_records: { count: number }[];
};

export default async function ProductsPage({ searchParams }: PageProps<'/dashboard/products'>) {
  const { org, user, canEdit } = await currentOrg();
  const t = await getT();
  const params = await searchParams;
  const q = searchText(params.q);
  const db = await userClient();
  let query = db
    .from('products')
    .select('id, name, brand, category, archived_at, scent_of, product_formulations(count), pif_records(count)')
    .eq('organisation_id', org.organisationId);
  if (q) query = query.or(containsFilter(['name', 'brand', 'category'], q));
  const { data, error } = await query.order('archived_at', { nullsFirst: true }).order('name');
  // Each product is followed by its scents. A scent whose product is not listed stands where its own name puts it.
  const rows = (data ?? []) as unknown as Row[];
  const listed = new Map(rows.map((p) => [p.id, p.name]));
  const others = [...new Set(rows.flatMap((p) => (p.scent_of && !listed.has(p.scent_of) ? [p.scent_of] : [])))];
  const mains = new Map(listed);
  if (others.length) {
    const { data: found } = await db
      .from('products')
      .select('id, name')
      .eq('organisation_id', org.organisationId)
      .in('id', others);
    for (const m of found ?? []) mains.set(m.id, m.name);
  }
  const products = rows
    .filter((p) => !p.scent_of || !listed.has(p.scent_of))
    .flatMap((p) => [p, ...rows.filter((s) => s.scent_of === p.id)]);
  const none = !error && !q && products.length === 0;
  // The form opens from the button (?add=1); an account without products starts with it open.
  const adding = canEdit && (params.add === '1' || none);

  const name = (p: Row) => (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Link
        href={`/dashboard/products/${p.id}`}
        className="font-semibold wrap-anywhere text-plum-900 underline-offset-4 hover:underline"
      >
        {p.name}
      </Link>
      {p.archived_at && <Badge>{t('Archived')}</Badge>}
      {p.scent_of && (
        <span className="w-full text-sm wrap-anywhere text-muted">
          {t('Scent of {product}', { product: mains.get(p.scent_of) ?? '' })}
        </span>
      )}
    </span>
  );

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        description={t('Your cosmetic products, with their formulations and PIFs.')}
        actions={
          canEdit &&
          !adding && (
            <ButtonLink href="/dashboard/products?add=1">
              <PlusIcon className="h-4 w-4" />
              {t('Add a product')}
            </ButtonLink>
          )
        }
      >
        {t('Products')}
      </PageTitle>
      {!canEdit && <ReadOnlyNotice />}
      <PlacesNote organisationId={org.organisationId} userId={user.id} />
      {adding && (
        <section aria-labelledby="add-product-title" className="card flex flex-col gap-4 border-lavender bg-plum-50">
          <h2 id="add-product-title" className="text-lg">
            {t('Add a product')}
          </h2>
          <ActionForm
            action={createProduct}
            className="grid gap-x-5 gap-y-4 sm:grid-cols-2 xl:grid-cols-4"
            testId="new-product"
          >
            <Field label={t('Product name')}>
              <Input name="name" required maxLength={200} autoFocus={!none} />
            </Field>
            <Field label={t('Brand')}>
              <Input name="brand" maxLength={200} />
            </Field>
            <Field label={t('Category')} hint={t('For example: face cream, shampoo, lip balm.')}>
              <Input name="category" maxLength={100} />
            </Field>
            <Field label={t('Product type')} hint={t('For example: leave-on or rinse-off.')}>
              <Input name="product_type" maxLength={100} />
            </Field>
            <div className="flex flex-wrap gap-3 sm:col-span-2 xl:col-span-4">
              <Button>{t('Add product')}</Button>
              {!none && (
                <ButtonLink href="/dashboard/products" variant="ghost">
                  {t('Cancel')}
                </ButtonLink>
              )}
            </div>
          </ActionForm>
        </section>
      )}
      {(products.length > 0 || q) && (
        <ListSearch
          action="/dashboard/products"
          label={t('Search by product, brand or category')}
          q={q}
          active={q !== ''}
        />
      )}
      {error ? (
        <p role="alert" className="text-red-700">
          {t('We could not load your products. Please try again.')}
        </p>
      ) : products.length === 0 ? (
        <p className="text-muted">{q ? t('No product matches your search.') : t('No products yet.')}</p>
      ) : (
        <>
          <DataTableCard className="hidden md:block">
            <Table flush data-testid="products-table" label={t('Products')}>
              <thead>
                <tr>
                  <Th>{t('Product')}</Th>
                  <Th>{t('Brand')}</Th>
                  <Th>{t('Category')}</Th>
                  <Th className="text-right">{t('Formulations')}</Th>
                  <Th className="pr-5! text-right sm:pr-6!">PIFs</Th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p.id}>
                    <Td>{name(p)}</Td>
                    <Td>{p.brand}</Td>
                    <Td>{p.category}</Td>
                    <Td className="text-right tabular-nums">{p.product_formulations[0]?.count ?? 0}</Td>
                    <Td className="pr-5! text-right tabular-nums sm:pr-6!">{p.pif_records[0]?.count ?? 0}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </DataTableCard>
          <ul className="card py-0! [&>li:last-child]:border-b-0 md:hidden" aria-label={t('Products')}>
            {products.map((p) => (
              <li key={p.id} className="flex flex-col gap-1 border-b border-line py-4">
                {name(p)}
                {(p.brand || p.category) && (
                  <span className="text-muted">{[p.brand, p.category].filter(Boolean).join(', ')}</span>
                )}
                <span className="flex flex-wrap gap-x-5 text-sm text-muted">
                  <span>
                    {t.n(p.product_formulations[0]?.count ?? 0, '{count} formulation', '{count} formulations')}
                  </span>
                  <span>{t.n(p.pif_records[0]?.count ?? 0, '{count} PIF', '{count} PIFs')}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
