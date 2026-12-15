import type { Metadata } from 'next';
import { ActionForm } from '@/components/forms/action-form';
import { Button, Card, PageTitle } from '@/components/ui/form';
import { requireUser } from '@/lib/auth/session';
import { isWellFormedToken } from '@/lib/auth/invitations';
import { acceptInvitationAction } from '../../_actions/organisation';

export const metadata: Metadata = { title: 'Accept invitation', referrer: 'no-referrer' };

/**
 * Invitation links open this page; nothing happens until the signed-in user confirms (POST), so
 * link previews and prefetching cannot accept an invitation. The database checks the token hash,
 * expiry, single use and that the signed-in, confirmed e-mail address is the invited one.
 */
export default async function AcceptInvitationPage({ searchParams }: PageProps<'/dashboard/invitations/accept'>) {
  const user = await requireUser();
  const { token } = await searchParams;
  const value = typeof token === 'string' && isWellFormedToken(token) ? token : null;
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PageTitle>Accept invitation</PageTitle>
      <Card>
        {value ? (
          <>
            <p className="mb-4 text-sm">
              You are signed in as <strong>{user.email}</strong>. An invitation can only be accepted by the e-mail
              address it was sent to. Joining does not change the organisation you are currently working for.
            </p>
            <ActionForm action={acceptInvitationAction} testId="accept-invitation">
              <input type="hidden" name="token" value={value} />
              <Button>Accept invitation</Button>
            </ActionForm>
          </>
        ) : (
          <p data-testid="invitation-invalid" className="text-sm">
            This invitation link is not valid. Ask the organisation administrator for a new invitation.
          </p>
        )}
      </Card>
    </div>
  );
}
