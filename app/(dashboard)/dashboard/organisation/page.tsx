import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { Button, PageTitle } from '@/components/ui/form';
import { ROLE_LABEL } from '@/components/dashboard/roles';
import { getT } from '@/lib/i18n/server';
import { selectedOrganisation } from '@/lib/pif/context';
import { chooseOrganisation } from '../_actions/organisation';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Choose organisation') };
}

/**
 * The one place a user chooses the organisation they work for (SEC-L9). It reads the selection
 * directly (not currentOrg) because currentOrg sends users without a selection here.
 */
export default async function OrganisationPage() {
  const [{ selected, memberships }, t] = await Promise.all([selectedOrganisation(), getT()]);
  return (
    <div className="flex flex-col gap-6">
      <PageTitle description={t('Everything you do in the dashboard acts for the organisation you choose here.')}>
        {t('Choose organisation')}
      </PageTitle>
      {memberships.length === 0 ? (
        <p data-testid="no-membership" className="max-w-[70ch]">
          {t('Your account does not belong to any organisation. Ask an organisation administrator to invite you.')}
        </p>
      ) : (
        <ul className="card max-w-4xl py-0! [&>li:last-child]:border-b-0" data-testid="organisation-list">
          {memberships.map((m) => (
            <li
              key={m.organisationId}
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line py-4"
            >
              <div className="min-w-0">
                <p className="font-semibold break-words text-plum-900">{m.organisationName}</p>
                <p className="text-muted">{t(ROLE_LABEL[m.role])}</p>
              </div>
              {selected?.organisationId === m.organisationId ? (
                <p data-testid="current-organisation" className="font-medium text-sage-800">
                  {t('Current organisation')}
                </p>
              ) : (
                <ActionForm action={chooseOrganisation} testId={`choose-${m.organisationName}`} leavesOrganisation>
                  <input type="hidden" name="organisation_id" value={m.organisationId} />
                  <Button variant="secondary">{t('Work for {name}', { name: m.organisationName })}</Button>
                </ActionForm>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
