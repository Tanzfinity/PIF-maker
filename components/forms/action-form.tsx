'use client';

import { startTransition, useActionState, useEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { useLeaveGuard } from '@/components/pif/unsaved-changes';

/**
 * `download` is a short-lived signed link to open once: returned instead of a redirect, so the form
 * is not left pending (a redirect to a file download never completes the client navigation).
 */
export type ActionState = { error?: string; message?: string; download?: string } | undefined;

/**
 * A form bound to a server action that returns { error } or { message }.
 *
 * React resets the fields of `<form action={…}>` after every action, also when the action refuses the
 * input, and everything typed was lost. So the submit is handled here (React then starts no action and
 * no reset of its own), and the form is reset only after the action succeeded. `action` stays on the
 * form: it still works if it is submitted before the page's JavaScript has loaded.
 */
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
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state && !state.error) form.current?.reset();
    if (state?.download) window.location.assign(state.download);
  }, [state]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    if (leavesOrganisation) guard.onSubmit(e);
    if (e.defaultPrevented) return;
    e.preventDefault();
    // Read before the fieldset is disabled; includes the button that was pressed.
    const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => formAction(data));
  };

  return (
    <form
      ref={form}
      action={formAction}
      onSubmit={onSubmit}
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
