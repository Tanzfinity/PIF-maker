'use client';

import { useActionState, type ReactNode } from 'react';

export type ActionState = { error?: string; message?: string } | undefined;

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
        <p role="status" className="text-sm text-moss">
          {state.message}
        </p>
      )}
    </form>
  );
}
