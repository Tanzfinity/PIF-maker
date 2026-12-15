import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/forms/action-form';
import { Button, Card, Field, PageTitle, ReadOnlyNotice, Select } from '@/components/ui/form';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import { createPifRecord } from '../../_actions/pif';

export const metadata: Metadata = { title: 'Create PIF' };

export default async function CreatePifPage() {
  const { org, canEdit } = await currentOrg();
  const db = await userClient();
  const { data: products } = await db
    .from('products')
    .select('id, name')
    .eq('organisation_id', org.organisationId)
    .is('archived_at', null)
    .order('name');
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PageTitle description="A PIF is prepared for one product and one market. Great Britain, Northern Ireland and the European Union each have their own regulatory profile.">
        Create PIF
      </PageTitle>
      {!canEdit ? (
        <ReadOnlyNotice />
      ) : (products ?? []).length === 0 ? (
        <Card>
          <p className="text-sm">
            Add a product first in{' '}
            <Link href="/dashboard/products" className="underline">
              My Products
            </Link>
            .
          </p>
        </Card>
      ) : (
        <Card>
          <ActionForm action={createPifRecord} testId="create-pif">
            <Field label="Product">
              <Select name="product_id" required>
                {(products ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Market">
              <Select name="market" defaultValue="GB">
                <option value="GB">Great Britain (UK Cosmetics Regulation)</option>
                <option value="NI">Northern Ireland (Regulation (EC) No 1223/2009 as applied in NI)</option>
                <option value="EU">European Union (Regulation (EC) No 1223/2009)</option>
              </Select>
            </Field>
            <div>
              <Button>Start the wizard</Button>
            </div>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
