'use client';

import { useActionState, useEffect, type ReactNode } from 'react';
import { useLeaveGuard } from '@/components/pif/unsaved-changes';

/**
 * `download` is a short-lived signed link to open once: returned instead of a redirect, so the form
 * is not left pending (a redirect to a file download never completes the client navigation).
 */
export type ActionState = { error?: string; message?: string; download?: string } | undefined;

/** A form bound to a server action that returns { error } or { message }. */
export function ActionForm({
  action,
  children,
  className = 'flex flex-col gap-4',
  testId,
  leavesOrganisation = false,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  children: ReactNode;
  className?: string;
  testId?: string;
  /** WP1: the action changes the working organisation, so unsaved PIF text is settled or asked about first. */
  leavesOrganisation?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const guard = useLeaveGuard();
  useEffect(() => {
    if (state?.download) window.location.assign(state.download);
  }, [state]);
  return (
    <form
      action={formAction}
      onSubmit={leavesOrganisation ? guard.onSubmit : undefined}
      className={className}
      data-testid={testId}
      aria-busy={pending}
    >
      <fieldset disabled={pending} className="contents">
        {children}
      </fieldset>
      {state?.error && (
        <p role="alert" className="text-sm text-red-700">
          {state.error}
        </p>
      )}
      {state?.message && (
        <p role="status" className="text-sm text-sage-800">
          {state.message}
        </p>
      )}
      {leavesOrganisation && guard.question}
    </form>
  );
}
