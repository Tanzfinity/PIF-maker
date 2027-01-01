import { formatDate } from '@/components/dashboard/format';
import { ROLE_LABEL } from '@/components/dashboard/roles';
import { Section } from '@/components/dashboard/section';
import { ActionForm } from '@/components/forms/action-form';
import { Badge, Button } from '@/components/ui/form';
import { invitationsAvailable } from '@/lib/auth/invitations';
import type { Membership, Role } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { withdrawInvitationAction } from '../_actions/invitations';
import { InviteForm } from '../invitations/invite-form';

export type Invitation = {
  id: string;
  email: string;
  role: Role;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
};

/**
 * Creating, listing and withdrawing invitations of the selected organisation. Rendered for
 * administrators and owners only; the rows come from organisation_invitations, which RLS shows to
 * them without the token hash. The database checks the role again for every change.
 */
export async function InvitationsSection({ org, invitations }: { org: Membership; invitations: Invitation[] }) {
  const t = await getT();
  const available = await invitationsAvailable(await userClient()).catch(() => null);
  if (!available) {
    return (
      <Section title={t('Invitations')}>
        <p data-testid="invitations-unavailable" className="text-muted">
          {available === false
            ? t('Inviting people is not available yet.')
            : t('We could not load the invitations. Please try again.')}
        </p>
      </Section>
    );
  }
  const waiting = invitations.filter((i) => !i.accepted_at && !i.revoked_at);
  return (
    <Section
      title={t('Invitations')}
      description={t(
        'Create a link for one person and send it to them yourself. They need a PIF Studio account with that e-mail address. The link works once and expires after seven days.',
      )}
    >
      <InviteForm canInviteAdmins={org.role === 'owner'} />
      <h3 className="mt-8 mb-3 text-base">{t('Waiting for an answer')}</h3>
      {waiting.length === 0 ? (
        <p data-testid="no-invitations" className="text-muted">
          {t('No open invitations.')}
        </p>
      ) : (
        <ul data-testid="invitations" className="border-t border-line-strong">
          {waiting.map((i) => (
            <li
              key={i.id}
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line py-4"
            >
              <div className="min-w-0 grow basis-64">
                <p className="font-semibold break-all text-plum-900">{i.email}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
                  <span>{t(ROLE_LABEL[i.role])}</span>
                  {new Date(i.expires_at) <= new Date() ? (
                    <Badge tone="warning">{t('Expired')}</Badge>
                  ) : (
                    <span>{t('Expires {date}', { date: formatDate(t.locale, i.expires_at) })}</span>
                  )}
                </p>
              </div>
              <ActionForm action={withdrawInvitationAction} testId="withdraw-invitation">
                <input type="hidden" name="invitation_id" value={i.id} />
                <Button variant="secondary" aria-label={t('Withdraw the invitation for {email}', { email: i.email })}>
                  {t('Withdraw')}
                </Button>
              </ActionForm>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
