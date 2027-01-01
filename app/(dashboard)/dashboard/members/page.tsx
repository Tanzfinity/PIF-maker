import type { Metadata } from 'next';
import { ROLE_HELP, ROLE_LABEL } from '@/components/dashboard/roles';
import { Section } from '@/components/dashboard/section';
import { PageTitle } from '@/components/ui/form';
import { hasRole, type Role } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { currentOrg } from '@/lib/pif/context';
import { InvitationsSection, type Invitation } from './invitations-section';
import { MemberRow, type Member } from './member-row';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Users'), robots: { index: false, follow: false } };
}

/**
 * Members of the selected organisation (RLS: any member may list them). Names come from profiles
 * shared within the organisation; e-mail addresses are not readable by customers (auth.users is
 * not exposed), so members without a profile name are shown as "Member".
 */
export default async function MembersPage() {
  const [{ org, user }, t] = await Promise.all([currentOrg(), getT()]);
  const isAdmin = hasRole(org.role, 'admin');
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
          .select('id, email, role, expires_at, accepted_at, revoked_at')
          .eq('organisation_id', org.organisationId)
          .order('created_at', { ascending: false })
          .is('accepted_at', null)
          .is('revoked_at', null)
          .limit(50)
      : Promise.resolve({ data: [] as Invitation[] }),
  ]);
  if (error) throw new Error('Could not load members');
  const members = (memberRows ?? []) as Member[];
  const { data: profileRows } = members.length
    ? await db
        .from('profiles')
        .select('id, full_name')
        .in(
          'id',
          members.map((m) => m.user_id),
        )
    : { data: [] };
  const names = new Map((profileRows ?? []).map((p) => [p.id as string, (p.full_name as string | null)?.trim()]));

  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        description={t('People who can work in {organisation}, and their roles.', {
          organisation: org.organisationName,
        })}
      >
        {t('Users')}
      </PageTitle>
      <div className="grid items-start gap-10 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="flex min-w-0 flex-col gap-10">
          <div className="flex flex-col gap-4">
            <ul data-testid="members" aria-label={t('Members')} className="border-t border-line-strong">
              {members.map((m) => (
                <MemberRow
                  key={m.id}
                  member={m}
                  name={names.get(m.user_id)}
                  self={m.user_id === user.id}
                  viewerRole={org.role}
                  organisationName={org.organisationName}
                />
              ))}
            </ul>
            <p className="max-w-[70ch] text-sm text-muted">
              {isAdmin
                ? t('An organisation always keeps at least one owner. Member e-mail addresses are not shown here.')
                : t('Only owners and admins can change roles or remove members.')}
            </p>
          </div>
          {/* Admins and owners only, as in RLS; the token hash is never selected (column grant, migration 2100). */}
          {isAdmin && <InvitationsSection org={org} invitations={(invitationRows ?? []) as Invitation[]} />}
        </div>
        <Section title={t('What each role can do')} className="rounded-2xl bg-lavender-100 p-6">
          <dl className="flex flex-col gap-4">
            {(['viewer', 'editor', 'admin', 'owner'] as Role[]).map((r) => (
              <div key={r}>
                <dt className="font-semibold text-plum-900">{t(ROLE_LABEL[r])}</dt>
                <dd>{t(ROLE_HELP[r])}</dd>
              </div>
            ))}
          </dl>
        </Section>
      </div>
    </div>
  );
}
