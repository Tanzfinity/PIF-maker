import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button, Card, PageTitle, ReadOnlyNotice, Select } from '@/components/ui/form';
import { DataTableCard, Table, Td, Th } from '@/components/ui/table';
import { TabLinks } from '@/components/ui/tabs';
import { initialsOf } from '@/components/dashboard/initials';
import { hasRole, type Role } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { currentOrg } from '@/lib/pif/context';
import { changeMemberRole, removeMember } from '../_actions/members';

export const metadata: Metadata = { title: 'Users', robots: { index: false, follow: false } };

const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', editor: 'Editor', viewer: 'Viewer' };
// docs/security/security-model.md §1 (capability table).
const ROLE_HELP: Record<Role, string> = {
  viewer: 'Reads products, PIFs, documents, balances and history.',
  editor: 'Also edits products and the PIF wizard, uploads documents and generates PIFs.',
  admin: 'Also buys credits, manages billing, the business profile and members.',
  owner: 'Also requests account closure and manages owners.',
};
const day = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(new Date(iso));

type Member = { id: string; user_id: string; role: Role; created_at: string };
type Invitation = {
  id: string;
  email: string;
  role: Role;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

function invitationStatus(i: Invitation): { label: string; tone: 'info' | 'neutral' | 'warning' | 'accent' } {
  if (i.accepted_at) return { label: 'Accepted', tone: 'info' };
  if (i.revoked_at) return { label: 'Withdrawn', tone: 'neutral' };
  if (new Date(i.expires_at) <= new Date()) return { label: 'Expired', tone: 'warning' };
  return { label: 'Open', tone: 'accent' };
}

/**
 * Members of the selected organisation (RLS: any member may list them). Names come from profiles
 * shared within the organisation; e-mail addresses are not readable by customers (auth.users is
 * not exposed), so members without a profile name are shown as "Member". Invitations are listed
 * for admins and owners only (RLS) and never include the token hash (column grant, migration 2100).
 */
export default async function MembersPage() {
  const { org, user } = await currentOrg();
  const isAdmin = hasRole(org.role, 'admin');
  const isOwner = org.role === 'owner';
  const db = await userClient();
  const [{ data: memberRows, error }, { data: invitationRows }] = await Promise.all([
    db
      .from('organisation_members')
      .select('id, user_id, role, created_at')
      .eq('organisation_id', org.organisationId)
      .order('created_at'),
    isAdmin
      ? db
          .from('organisation_invitations')
          .select('id, email, role, expires_at, accepted_at, revoked_at, created_at')
          .eq('organisation_id', org.organisationId)
          .order('created_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [] as Invitation[] }),
  ]);
  if (error) throw new Error('Could not load members');
  const members = (memberRows ?? []) as Member[];
  const invitations = (invitationRows ?? []) as Invitation[];
  const { data: profileRows } = members.length
    ? await db
        .from('profiles')
        .select('id, full_name')
        .in(
          'id',
          members.map((m) => m.user_id),
        )
    : { data: [] };
  const names = new Map((profileRows ?? []).map((p) => [p.id as string, (p.full_name as string | null) ?? '']));

  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <PageTitle description={`People who can work in ${org.organisationName}, and their roles.`}>Users</PageTitle>
      <TabLinks
        label="Organisation sections"
        items={[
          { label: 'Organisation', href: '/dashboard/business' },
          { label: 'Users', href: '/dashboard/members', current: true },
        ]}
      />
      {!isAdmin && <ReadOnlyNotice />}

      <DataTableCard title="Users">
        <Table flush data-testid="members" label="Users">
          <caption className="sr-only">Members of {org.organisationName}</caption>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Role</Th>
              <Th>Member since</Th>
              {isAdmin && <Th className="pr-5 text-right">Manage</Th>}
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const self = m.user_id === user.id;
              // Same rule as the RLS policies: admins manage non-owners; only owners manage owners.
              const manageable = isAdmin && !self && (m.role !== 'owner' || isOwner);
              const name = names.get(m.user_id)?.trim();
              return (
                <tr key={m.id} data-testid="member">
                  <Td className="align-middle">
                    <span className="flex items-center gap-3">
                      <span
                        aria-hidden="true"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-lavender-100 text-xs font-semibold text-plum-800"
                      >
                        {initialsOf(name || null, null)}
                      </span>
                      <span>
                        <span className="font-medium text-plum-900">{name || 'Member'}</span>
                        {self && <span className="ml-2 text-xs text-muted">(you)</span>}
                      </span>
                    </span>
                  </Td>
                  <Td className="align-middle">
                    <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>{ROLE_LABEL[m.role]}</Badge>
                  </Td>
                  <Td className="align-middle whitespace-nowrap text-muted">{day(m.created_at)}</Td>
                  {isAdmin && (
                    <Td className="pr-5 text-right">
                      {manageable ? (
                        <div className="flex flex-col items-end gap-3">
                          <ActionForm
                            action={changeMemberRole}
                            className="flex flex-wrap items-center justify-end gap-2"
                            testId="change-role"
                          >
                            <input type="hidden" name="member_id" value={m.id} />
                            <Select name="role" defaultValue={m.role} aria-label={`Role for ${name || 'this member'}`}>
                              {(isOwner
                                ? (['viewer', 'editor', 'admin', 'owner'] as Role[])
                                : (['viewer', 'editor', 'admin'] as Role[])
                              ).map((r) => (
                                <option key={r} value={r}>
                                  {ROLE_LABEL[r]}
                                </option>
                              ))}
                            </Select>
                            <Button variant="secondary">Change role</Button>
                          </ActionForm>
                          <details className="text-left text-sm">
                            <summary className="cursor-pointer text-right text-red-800 underline underline-offset-2">
                              Remove…
                            </summary>
                            <ActionForm
                              action={removeMember}
                              className="mt-2 flex flex-col gap-2"
                              testId="remove-member"
                            >
                              <input type="hidden" name="member_id" value={m.id} />
                              <label className="flex items-start gap-2">
                                <input type="checkbox" name="confirm" required className="mt-1" />
                                <span>Remove this person from {org.organisationName}.</span>
                              </label>
                              <div>
                                <Button variant="danger">Remove member</Button>
                              </div>
                            </ActionForm>
                          </details>
                        </div>
                      ) : (
                        <span className="text-xs text-muted">
                          {self ? 'Your own membership' : 'Only an owner can change an owner'}
                        </span>
                      )}
                    </Td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </Table>
        <p className="border-t border-line px-5 py-3 text-xs text-muted">
          An organisation always keeps at least one owner. Member e-mail addresses are not shown here.
        </p>
      </DataTableCard>

      <Card title="Roles">
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          {(['owner', 'admin', 'editor', 'viewer'] as Role[]).map((r) => (
            <div key={r}>
              <dt className="font-medium text-plum-900">{ROLE_LABEL[r]}</dt>
              <dd className="text-muted">{ROLE_HELP[r]}</dd>
            </div>
          ))}
        </dl>
      </Card>

      {isAdmin && (
        <Card title="Invitations">
          <p className="mb-4 text-sm text-muted">
            Sending invitations from this page is not available yet. Existing invitations for this organisation are
            listed with their status. A person accepts an invitation by opening its link while signed in with the
            invited e-mail address.
          </p>
          {invitations.length > 0 ? (
            <Table data-testid="invitations" label="Invitations">
              <caption className="sr-only">Invitations to {org.organisationName}</caption>
              <thead>
                <tr>
                  <Th>E-mail</Th>
                  <Th>Role</Th>
                  <Th>Sent</Th>
                  <Th>Expires</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {invitations.map((i) => {
                  const s = invitationStatus(i);
                  return (
                    <tr key={i.id}>
                      <Td className="break-all">{i.email}</Td>
                      <Td>{ROLE_LABEL[i.role]}</Td>
                      <Td className="whitespace-nowrap text-muted">{day(i.created_at)}</Td>
                      <Td className="whitespace-nowrap text-muted">{day(i.expires_at)}</Td>
                      <Td>
                        <Badge tone={s.tone}>{s.label}</Badge>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          ) : (
            <p data-testid="no-invitations" className="text-sm text-muted">
              No invitations yet.
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
