import type { Metadata } from 'next';
import { ROLE_LABEL } from '@/components/dashboard/roles';
import { PageTitle } from '@/components/ui/form';
import {
  invitationState,
  InvitationsUnavailableError,
  isWellFormedToken,
  type ClosedInvitationState,
  type InvitationState,
} from '@/lib/auth/invitations';
import { requireUser } from '@/lib/auth/session';
import { userClient } from '@/lib/database/server';
import { getT } from '@/lib/i18n/server';
import { AcceptForm } from './accept-form';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('Accept invitation'), referrer: 'no-referrer' };
}

type Closed = ClosedInvitationState | 'unavailable';
const PROBLEM: Record<Closed, string> = /* i18n */ {
  invalid: 'This invitation link is not valid.',
  expired: 'This invitation has expired.',
  used: 'This invitation has already been used.',
  withdrawn: 'This invitation was withdrawn or replaced by a newer one.',
  wrong_account: 'This invitation is for a different e-mail address.',
  email_not_confirmed: 'Your e-mail address is not confirmed yet.',
  already_member: 'You are already a member of this organisation.',
  unavailable: 'Invitations are not available yet.',
};
const NEXT_STEP: Record<Closed, string> = /* i18n */ {
  invalid: 'Check that you opened the whole link, or ask for a new one.',
  expired: 'Ask the organisation for a new link.',
  used: 'Each link works once. If you accepted it, the organisation is in your list of organisations.',
  withdrawn: 'Use the newest link you received, or ask the organisation for a new one.',
  wrong_account: 'Sign out, sign in with the invited address, then open the link again.',
  email_not_confirmed: 'Confirm your e-mail address first, then open the link again.',
  already_member: 'There is nothing to accept.',
  unavailable: 'Please try the link again later.',
};

async function stateOf(token: string | null): Promise<InvitationState | { state: 'unavailable' }> {
  if (!token) return { state: 'invalid' };
  try {
    return await invitationState(await userClient(), token);
  } catch (e) {
    if (e instanceof InvitationsUnavailableError) return { state: 'unavailable' };
    throw e;
  }
}

/**
 * Invitation links open this page. It only reads: nothing happens until the signed-in user confirms
 * (POST), so link previews and prefetching cannot accept an invitation. The database checks
 * everything again when the invitation is accepted.
 */
export default async function AcceptInvitationPage({ searchParams }: PageProps<'/dashboard/invitations/accept'>) {
  const user = await requireUser();
  const t = await getT();
  const { token } = await searchParams;
  const value = typeof token === 'string' && isWellFormedToken(token) ? token : null;
  const invitation = await stateOf(value);
  return (
    <div className="flex flex-col gap-6">
      <PageTitle>{t('Accept invitation')}</PageTitle>
      <section className="card max-w-3xl">
        <AcceptForm token={value ?? ''} open={invitation.state === 'open'}>
          {invitation.state === 'open' ? (
            <>
              <p className="text-lg text-plum-900">
                {t('{organisation} invited you to join.', { organisation: invitation.organisationName })}
              </p>
              <p className="mt-2 font-medium">{t('Your role: {role}', { role: t(ROLE_LABEL[invitation.role]) })}</p>
              <p className="mt-4 max-w-[70ch] text-muted">
                {t('Joining does not change the organisation you are currently working for.')}
              </p>
            </>
          ) : (
            <div data-testid={`invitation-${invitation.state}`}>
              <p role="alert" className="text-lg text-plum-900">
                {t(PROBLEM[invitation.state])}
              </p>
              <p className="mt-2 max-w-[70ch] text-muted">{t(NEXT_STEP[invitation.state])}</p>
            </div>
          )}
          <p className="mt-4 break-words text-muted">
            {t('You are signed in as {email}.', { email: user.email ?? '' })}
          </p>
        </AcceptForm>
      </section>
    </div>
  );
}
