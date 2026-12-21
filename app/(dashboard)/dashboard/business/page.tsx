import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { Button, Card, Field, Input, PageTitle, ReadOnlyNotice, Textarea } from '@/components/ui/form';
import { TabLinks } from '@/components/ui/tabs';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import { hasRole } from '@/lib/auth/session';
import { saveResponsiblePerson, setResponsiblePersonArchived, updateOrganisation } from '../_actions/business';

export const metadata: Metadata = { title: 'Organisation' };

type Rp = {
  id: string;
  name: string;
  address: string;
  country: string;
  email: string | null;
  phone: string | null;
  market_scope: string[];
  archived_at: string | null;
  revision: number;
};

export default async function BusinessPage() {
  const { org, canEdit } = await currentOrg();
  const isAdmin = hasRole(org.role, 'admin');
  const db = await userClient();
  const [{ data: o }, { data: rps }] = await Promise.all([
    db.from('organisations').select('*').eq('id', org.organisationId).single(),
    db.from('responsible_persons').select('*').eq('organisation_id', org.organisationId).order('name'),
  ]);
  const list = (rps ?? []) as Rp[];
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageTitle description="Your business details and the Responsible Persons named in your PIFs.">
        Organisation
      </PageTitle>
      <TabLinks
        label="Organisation sections"
        items={[
          { label: 'Organisation', href: '/dashboard/business', current: true },
          { label: 'Users', href: '/dashboard/members' },
        ]}
      />
      {!canEdit && <ReadOnlyNotice />}
      <Card title="Business details">
        <ActionForm action={updateOrganisation} testId="organisation-form" className="grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="revision" value={o?.revision ?? 0} />
          <Field label="Business name">
            <Input name="name" defaultValue={o?.name ?? ''} required maxLength={200} disabled={!isAdmin} />
          </Field>
          <Field label="Legal name">
            <Input name="legal_name" defaultValue={o?.legal_name ?? ''} maxLength={200} disabled={!isAdmin} />
          </Field>
          <Field label="Company number">
            <Input name="company_number" defaultValue={o?.company_number ?? ''} maxLength={50} disabled={!isAdmin} />
          </Field>
          <Field label="Country" hint="Two-letter code, for example GB, IE or FR.">
            <Input name="country" defaultValue={o?.country ?? ''} maxLength={2} disabled={!isAdmin} />
          </Field>
          <Field label="Address line 1">
            <Input name="address_line1" defaultValue={o?.address_line1 ?? ''} maxLength={200} disabled={!isAdmin} />
          </Field>
          <Field label="Address line 2">
            <Input name="address_line2" defaultValue={o?.address_line2 ?? ''} maxLength={200} disabled={!isAdmin} />
          </Field>
          <Field label="Town or city">
            <Input name="city" defaultValue={o?.city ?? ''} maxLength={100} disabled={!isAdmin} />
          </Field>
          <Field label="Postcode">
            <Input name="postcode" defaultValue={o?.postcode ?? ''} maxLength={20} disabled={!isAdmin} />
          </Field>
          <Field label="Region">
            <Input name="region" defaultValue={o?.region ?? ''} maxLength={100} disabled={!isAdmin} />
          </Field>
          {isAdmin && (
            <div className="sm:col-span-2">
              <Button>Save business details</Button>
            </div>
          )}
        </ActionForm>
      </Card>

      <Card title="Responsible Persons">
        <p className="mb-4 text-sm text-muted">
          The Responsible Person is the legal or natural person who places the product on the market and must keep the
          PIF readily accessible at the address given on the label, for ten years after the last batch is placed on the
          market. Responsible Persons are archived, never deleted, so earlier PIFs keep their reference.
        </p>
        <ul className="flex flex-col gap-4" data-testid="responsible-persons">
          {list.map((rp) => (
            <li key={rp.id} className="rounded-md border border-line p-4">
              <RpForm rp={rp} canEdit={canEdit} />
              {canEdit && (
                <ActionForm action={setResponsiblePersonArchived} className="mt-2 flex gap-2">
                  <input type="hidden" name="id" value={rp.id} />
                  <input type="hidden" name="revision" value={rp.revision} />
                  <input type="hidden" name="archive" value={rp.archived_at ? '0' : '1'} />
                  <Button variant="secondary">{rp.archived_at ? 'Restore' : 'Archive'}</Button>
                </ActionForm>
              )}
            </li>
          ))}
          {list.length === 0 && <li className="text-sm text-muted">No Responsible Person yet.</li>}
        </ul>
        {canEdit && (
          <div className="mt-6 border-t border-line pt-4">
            <h3 className="mb-3 text-sm font-medium">Add a Responsible Person</h3>
            <RpForm canEdit />
          </div>
        )}
      </Card>
    </div>
  );
}

function RpForm({ rp, canEdit }: { rp?: Rp; canEdit: boolean }) {
  return (
    <ActionForm
      action={saveResponsiblePerson}
      className="grid gap-3 sm:grid-cols-2"
      testId={rp ? `rp-${rp.id}` : 'rp-new'}
    >
      {rp && <input type="hidden" name="id" value={rp.id} />}
      {rp && <input type="hidden" name="revision" value={rp.revision} />}
      {rp?.archived_at && <p className="text-xs text-muted sm:col-span-2">Archived</p>}
      <Field label="Name">
        <Input name="name" defaultValue={rp?.name ?? ''} required maxLength={200} disabled={!canEdit} />
      </Field>
      <Field label="Country" hint="Two-letter code.">
        <Input name="country" defaultValue={rp?.country ?? ''} required maxLength={2} disabled={!canEdit} />
      </Field>
      <Field label="Address">
        <Textarea
          name="address"
          rows={2}
          defaultValue={rp?.address ?? ''}
          required
          maxLength={500}
          disabled={!canEdit}
        />
      </Field>
      <div className="flex flex-col gap-3">
        <Field label="Email">
          <Input name="email" type="email" defaultValue={rp?.email ?? ''} maxLength={254} disabled={!canEdit} />
        </Field>
        <Field label="Phone">
          <Input name="phone" defaultValue={rp?.phone ?? ''} maxLength={50} disabled={!canEdit} />
        </Field>
      </div>
      <fieldset className="flex gap-4 text-sm sm:col-span-2">
        <legend className="mb-1 font-medium">Markets</legend>
        {(['GB', 'NI', 'EU'] as const).map((m) => (
          <label key={m} className="flex items-center gap-1.5">
            <input
              type="checkbox"
              name="market_scope"
              value={m}
              defaultChecked={rp ? rp.market_scope.includes(m) : true}
              disabled={!canEdit}
            />
            {m}
          </label>
        ))}
      </fieldset>
      {canEdit && (
        <div className="sm:col-span-2">
          <Button variant={rp ? 'secondary' : 'primary'}>{rp ? 'Save' : 'Add Responsible Person'}</Button>
        </div>
      )}
    </ActionForm>
  );
}
