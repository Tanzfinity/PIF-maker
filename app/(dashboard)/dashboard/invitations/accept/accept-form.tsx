'use client';

import { useActionState, type ReactNode } from 'react';
import { Button } from '@/components/ui/form';
import { TextLink } from '@/components/ui/text-link';
import { useT } from '@/lib/i18n/client';
import { joinOrganisationAction } from '../../_actions/invitations';

/**
 * The confirmation. After joining, the page is rendered again with the link now used (`children`
 * then says so); this component stays mounted and keeps showing the result instead.
 */
export function AcceptForm({ token, open, children }: { token: string; open: boolean; children: ReactNode }) {
  const t = useT();
  const [state, action, pending] = useActionState(joinOrganisationAction, undefined);
  if (state?.message) {
    return (
      <>
        <p role="status" className="text-lg text-plum-900">
          {state.message}
        </p>
        <p className="mt-4">
          <TextLink href="/dashboard/organisation">{t('Choose organisation')}</TextLink>
        </p>
      </>
    );
  }
  return (
    <>
      {children}
      {open && (
        <form action={action} aria-busy={pending} data-testid="accept-invitation" className="mt-6">
          <input type="hidden" name="token" value={token} />
          <Button disabled={pending}>{pending ? t('Joining…') : t('Accept invitation')}</Button>
        </form>
      )}
      {state?.error && (
        <p role="alert" className="mt-4 text-sm text-red-700">
          {state.error}
        </p>
      )}
    </>
  );
}
