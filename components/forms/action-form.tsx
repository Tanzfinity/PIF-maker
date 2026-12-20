'use client';

import { useActionState, useEffect, type ReactNode } from 'react';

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
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  useEffect(() => {
    if (state?.download) window.location.assign(state.download);
  }, [state]);
  return (
    <form action={formAction} className={className} data-testid={testId} aria-busy={pending}>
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
    </form>
  );
}
