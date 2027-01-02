'use client';

import { useActionState, useRef, useState } from 'react';
import { ROLE_LABEL } from '@/components/dashboard/roles';
import { Button, Field, Input, Select } from '@/components/ui/form';
import { useT } from '@/lib/i18n/client';
import { createInvitationAction } from '../_actions/invitations';

/** Creates an invitation, then shows its link. The link is not stored, so it cannot be shown again. */
export function InviteForm({ canInviteAdmins }: { canInviteAdmins: boolean }) {
  const t = useT();
  const [state, action, pending] = useActionState(createInvitationAction, undefined);
  const roles = canInviteAdmins ? (['viewer', 'editor', 'admin'] as const) : (['viewer', 'editor'] as const);
  return (
    <div className="flex flex-col gap-5">
      <form action={action} aria-busy={pending} data-testid="invite-member">
        <fieldset disabled={pending} className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 grow basis-64 sm:max-w-md [&_input]:w-full">
            <Field label={t('E-mail address')}>
              <Input name="email" type="email" required maxLength={320} autoComplete="off" />
            </Field>
          </div>
          <Field label={t('Role')}>
            <Select name="role" defaultValue="viewer">
              {roles.map((r) => (
                <option key={r} value={r}>
                  {t(ROLE_LABEL[r])}
                </option>
              ))}
            </Select>
          </Field>
          <Button>{pending ? t('Creating…') : t('Create invitation link')}</Button>
        </fieldset>
        {!canInviteAdmins && (
          <p className="mt-2 text-[0.8125rem] text-muted">{t('Only an owner can invite an administrator.')}</p>
        )}
        {state?.error && (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {state.error}
          </p>
        )}
      </form>
      {/* Always present, so screen readers announce the link when it appears. */}
      <div role="status">{state?.created && <NewLink key={state.created.link} {...state.created} />}</div>
    </div>
  );
}

function NewLink({ link, email }: { link: string; email: string }) {
  const t = useT();
  const field = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState('');

  async function copy() {
    field.current?.select();
    try {
      await navigator.clipboard.writeText(link);
      setResult(t('Link copied.'));
    } catch {
      // No clipboard access: the link is selected, ready to copy by hand.
      setResult(t('The link is selected. Copy it with your keyboard or menu.'));
    }
  }

  return (
    <div data-testid="invitation-link" className="flex flex-col gap-3 rounded-xl border border-lavender bg-plum-50 p-5">
      <p className="font-semibold break-words text-plum-900">{t('Invitation link for {email}', { email })}</p>
      <p className="max-w-[70ch] text-sm">
        {t(
          'Copy this link now and send it yourself. It is shown only once, and PIF Studio does not send an e-mail. Tell the person to sign in first, then open the link.',
        )}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          ref={field}
          readOnly
          value={link}
          aria-label={t('Invitation link')}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 grow basis-64"
        />
        <Button type="button" onClick={copy}>
          {t('Copy link')}
        </Button>
      </div>
      {result && <p className="text-sm text-sage-800">{result}</p>}
    </div>
  );
}
