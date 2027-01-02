import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { ButtonLink } from '@/components/ui/button-link';
import { Button, Field, PageTitle, ReadOnlyNotice, Select } from '@/components/ui/form';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { currentOrg } from '@/lib/pif/context';
import { createPifRecord } from '../../_actions/pif';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Create PIF') };
}

export default async function CreatePifPage() {
  const { org, canEdit } = await currentOrg();
  const t = await getT();
  const db = await userClient();
  const { data, error } = await db
    .from('products')
    .select('id, name')
    .eq('organisation_id', org.organisationId)
    .is('archived_at', null)
    .order('name');
  const products = data ?? [];
  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        breadcrumbs={[{ label: 'PIFs', href: '/dashboard/pifs' }, { label: t('Create PIF') }]}
        description={t('A PIF is prepared for one product and one market. Each market has its own rules.')}
      >
        {t('Create PIF')}
      </PageTitle>
      {!canEdit ? (
        <ReadOnlyNotice />
      ) : error ? (
        <p role="alert" className="text-red-700">
          {t('We could not load your products. Please try again.')}
        </p>
      ) : products.length === 0 ? (
        <div className="card flex max-w-2xl flex-col items-start gap-4">
          <p>{t('Add a product first. Then you can create its PIF.')}</p>
          <ButtonLink href="/dashboard/products?add=1">{t('Add a product')}</ButtonLink>
        </div>
      ) : (
        <ActionForm action={createPifRecord} testId="create-pif" className="card flex max-w-2xl flex-col gap-5">
          <Field label={t('Product')}>
            <Select name="product_id" required>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('Market')}>
            <Select name="market" defaultValue="GB">
              <option value="GB">{t('Great Britain (UK Cosmetics Regulation)')}</option>
              <option value="NI">{t('Northern Ireland (Regulation (EC) No 1223/2009 as applied in NI)')}</option>
              <option value="EU">{t('European Union (Regulation (EC) No 1223/2009)')}</option>
            </Select>
          </Field>
          <div>
            <Button>{t('Create PIF')}</Button>
          </div>
        </ActionForm>
      )}
    </div>
  );
}
