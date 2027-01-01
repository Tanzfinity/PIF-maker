import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { Section } from '@/components/dashboard/section';
import { Badge, Button, Field, Input, PageTitle, Textarea } from '@/components/ui/form';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { currentOrg } from '@/lib/pif/context';
import { hasRole } from '@/lib/auth/session';
import { saveResponsiblePerson, setResponsiblePersonArchived, updateOrganisation } from '../_actions/business';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Organisation') };
}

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

const MARKETS = { GB: 'Great Britain', NI: 'Northern Ireland', EU: 'European Union' }; /* i18n */
const MARKET_KEYS = ['GB', 'NI', 'EU'] as const;

export default async function BusinessPage() {
  const [{ org, canEdit }, t] = await Promise.all([currentOrg(), getT()]);
  const isAdmin = hasRole(org.role, 'admin');
  const db = await userClient();
  const [{ data: o }, { data: rps }] = await Promise.all([
    db.from('organisations').select('*').eq('id', org.organisationId).single(),
    db.from('responsible_persons').select('*').eq('organisation_id', org.organisationId).order('name'),
  ]);
  const list = (rps ?? []) as Rp[];
  return (
    <div className="flex flex-col gap-8">
      <PageTitle description={t('Your business details and the Responsible Persons named in your PIFs.')}>
        {t('Organisation')}
      </PageTitle>
      {!canEdit && <p role="note">{t('You have view-only access to this organisation.')}</p>}

      <Section
        title={t('Business details')}
        description={
          isAdmin
            ? t('The business name is printed on your PIFs.')
            : t('The business name is printed on your PIFs. Only owners and admins can change these details.')
        }
        split
        className="border-t-0 pt-0!"
      >
        <ActionForm
          action={updateOrganisation}
          testId="organisation-form"
          className="grid max-w-5xl gap-x-6 gap-y-5 sm:grid-cols-2"
        >
          <input type="hidden" name="revision" value={o?.revision ?? 0} />
          <Field label={t('Business name')}>
            <Input name="name" defaultValue={o?.name ?? ''} required maxLength={200} disabled={!isAdmin} />
          </Field>
          <Field label={t('Legal name')}>
            <Input name="legal_name" defaultValue={o?.legal_name ?? ''} maxLength={200} disabled={!isAdmin} />
          </Field>
          <Field label={t('Address line 1')}>
            <Input name="address_line1" defaultValue={o?.address_line1 ?? ''} maxLength={200} disabled={!isAdmin} />
          </Field>
          <Field label={t('Address line 2')}>
            <Input name="address_line2" defaultValue={o?.address_line2 ?? ''} maxLength={200} disabled={!isAdmin} />
          </Field>
          <Field label={t('Town or city')}>
            <Input name="city" defaultValue={o?.city ?? ''} maxLength={100} disabled={!isAdmin} />
          </Field>
          <Field label={t('Region')}>
            <Input name="region" defaultValue={o?.region ?? ''} maxLength={100} disabled={!isAdmin} />
          </Field>
          <Field label={t('Postcode')}>
            <Input name="postcode" defaultValue={o?.postcode ?? ''} maxLength={20} disabled={!isAdmin} />
          </Field>
          <Field label={t('Country')} hint={t('Two-letter code, for example GB, IE or FR.')}>
            <Input name="country" defaultValue={o?.country ?? ''} maxLength={2} disabled={!isAdmin} />
          </Field>
          <Field label={t('Company number')}>
            <Input name="company_number" defaultValue={o?.company_number ?? ''} maxLength={50} disabled={!isAdmin} />
          </Field>
          {isAdmin && (
            <div className="sm:col-span-2">
              <Button>{t('Save business details')}</Button>
            </div>
          )}
        </ActionForm>
      </Section>

      <Section
        title={t('Responsible Persons')}
        description={t(
          'The Responsible Person is the legal or natural person who places the product on the market. They must keep the PIF readily accessible at the address given on the label, for ten years after the last batch is placed on the market.',
        )}
        split
      >
        <div className="flex max-w-5xl flex-col gap-8">
          <ul className="[&>li:first-child]:pt-0" data-testid="responsible-persons">
            {list.map((rp) => (
              <RpRow key={rp.id} rp={rp} canEdit={canEdit} />
            ))}
            {list.length === 0 && (
              <li className="border-b border-line py-4 text-muted">{t('No Responsible Person yet.')}</li>
            )}
          </ul>
          {canEdit && (
            <div className="flex flex-col gap-4">
              <h3 className="text-base">{t('Add a Responsible Person')}</h3>
              <RpForm />
            </div>
          )}
        </div>
      </Section>
    </div>
  );
}

/** One Responsible Person: the facts first, the edit form on request. */
async function RpRow({ rp, canEdit }: { rp: Rp; canEdit: boolean }) {
  const t = await getT();
  const markets = MARKET_KEYS.filter((m) => rp.market_scope.includes(m)).map((m) => t(MARKETS[m]));
  const contact = [rp.email, rp.phone].filter(Boolean);
  return (
    <li className="flex flex-col gap-3 border-b border-line py-4">
      <div className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
        <div className="min-w-0 break-words">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-semibold text-plum-900">
            {rp.name}
            {rp.archived_at && <Badge>{t('Archived')}</Badge>}
          </p>
          <p className="whitespace-pre-line">{rp.address}</p>
          <p>{rp.country}</p>
        </div>
        <div className="min-w-0 break-words text-muted">
          <p>{markets.length ? t('Markets: {list}', { list: markets.join(', ') }) : t('No market chosen')}</p>
          {contact.map((c) => (
            <p key={c}>{c}</p>
          ))}
        </div>
      </div>
      {canEdit && (
        <details>
          <summary className="w-fit cursor-pointer font-semibold text-plum-700 underline underline-offset-2">
            {t('Edit or archive')}
          </summary>
          <div className="mt-5 flex flex-col gap-5">
            <RpForm rp={rp} />
            <ActionForm action={setResponsiblePersonArchived} className="flex flex-col items-start gap-2">
              <input type="hidden" name="id" value={rp.id} />
              <input type="hidden" name="revision" value={rp.revision} />
              <input type="hidden" name="archive" value={rp.archived_at ? '0' : '1'} />
              <p className="max-w-[70ch] text-sm text-muted">
                {t('Responsible Persons are archived, never deleted, so earlier PIFs keep their reference.')}
              </p>
              <Button variant="secondary">{rp.archived_at ? t('Restore') : t('Archive')}</Button>
            </ActionForm>
          </div>
        </details>
      )}
    </li>
  );
}

async function RpForm({ rp }: { rp?: Rp }) {
  const t = await getT();
  return (
    <ActionForm
      action={saveResponsiblePerson}
      className="grid gap-x-6 gap-y-5 sm:grid-cols-2"
      testId={rp ? `rp-${rp.id}` : 'rp-new'}
    >
      {rp && <input type="hidden" name="id" value={rp.id} />}
      {rp && <input type="hidden" name="revision" value={rp.revision} />}
      <Field label={t('Name')}>
        <Input name="name" defaultValue={rp?.name ?? ''} required maxLength={200} />
      </Field>
      <Field label={t('Country')} hint={t('Two-letter code, for example GB, IE or FR.')}>
        <Input name="country" defaultValue={rp?.country ?? ''} required maxLength={2} />
      </Field>
      <div className="sm:col-span-2">
        <Field label={t('Address')}>
          <Textarea name="address" rows={2} defaultValue={rp?.address ?? ''} required maxLength={500} />
        </Field>
      </div>
      <Field label={t('E-mail')}>
        <Input name="email" type="email" defaultValue={rp?.email ?? ''} maxLength={254} />
      </Field>
      <Field label={t('Phone')}>
        <Input name="phone" defaultValue={rp?.phone ?? ''} maxLength={50} />
      </Field>
      <fieldset className="flex flex-wrap gap-x-5 gap-y-2 sm:col-span-2">
        <legend className="mb-2 text-sm font-medium">{t('Markets')}</legend>
        {MARKET_KEYS.map((m) => (
          <label key={m} className="flex items-center gap-2">
            <input
              type="checkbox"
              name="market_scope"
              value={m}
              className="accent-plum-700"
              defaultChecked={rp ? rp.market_scope.includes(m) : true}
            />
            {t(MARKETS[m])}
          </label>
        ))}
      </fieldset>
      <div className="sm:col-span-2">
        <Button variant={rp ? 'secondary' : 'primary'}>{rp ? t('Save changes') : t('Add Responsible Person')}</Button>
      </div>
    </ActionForm>
  );
}
