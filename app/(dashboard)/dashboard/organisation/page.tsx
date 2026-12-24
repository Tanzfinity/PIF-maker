import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { Button, Card, PageTitle } from '@/components/ui/form';
import { selectedOrganisation } from '@/lib/pif/context';
import { chooseOrganisation } from '../_actions/organisation';

export const metadata: Metadata = { title: 'Choose organisation' };

/**
 * The one place a user chooses the organisation they work for (SEC-L9). It reads the selection
 * directly (not currentOrg) because currentOrg sends users without a selection here.
 */
export default async function OrganisationPage() {
  const { selected, memberships } = await selectedOrganisation();
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageTitle description="Everything you do in the dashboard acts for the organisation you choose here.">
        Choose organisation
      </PageTitle>
      {memberships.length === 0 ? (
        <Card>
          <p data-testid="no-membership" className="text-sm">
            Your account does not belong to any organisation. Ask an organisation administrator to invite you.
          </p>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="organisation-list">
          {memberships.map((m) => {
            const current = selected?.organisationId === m.organisationId;
            return (
              <li key={m.organisationId}>
                <Card>
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="font-medium">{m.organisationName}</p>
                      <p className="text-sm capitalize text-muted">{m.role}</p>
                    </div>
                    {current ? (
                      <span data-testid="current-organisation" className="text-sm text-muted">
                        Current organisation
                      </span>
                    ) : (
                      <ActionForm
                        action={chooseOrganisation}
                        testId={`choose-${m.organisationName}`}
                        leavesOrganisation
                      >
                        <input type="hidden" name="organisation_id" value={m.organisationId} />
                        <Button variant="secondary">Work for {m.organisationName}</Button>
                      </ActionForm>
                    )}
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
