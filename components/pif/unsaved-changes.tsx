'use client';

/**
 * WP1: unsaved PIF text outside its form (specification §3.7, §3.8, §5.1). The notice names the
 * step only and never shows the text itself.
 */
import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { buttonClass } from '@/components/ui/form';
import { AUTOSAVE_TEXT } from '@/lib/pif/autosave';
import { AutosaveRegistry, tabRegistry, type UnsavedStep } from '@/lib/pif/autosave-registry';

/** How long leaving waits for open saves before asking. An engineering value, not a policy. */
const LEAVE_WAIT_MS = 5000;

const none = new AutosaveRegistry();
const registry = () => (typeof window === 'undefined' ? none : tabRegistry());

function useRegistry() {
  const r = registry();
  return useSyncExternalStore(r.subscribe, r.getSnapshot, r.getServerSnapshot);
}

/** Tells this tab who is signed in now; text typed under another identity is dropped. */
export function AutosaveIdentity({ userId, organisationId }: { userId: string; organisationId: string | null }) {
  useEffect(() => tabRegistry().keepOnly({ userId, organisationId }), [userId, organisationId]);
  return null;
}

function stepText({ step, snapshot: { status, pending } }: UnsavedStep, title: string) {
  const name = `step ${step}, ${title}`;
  if (status.kind === 'saving')
    return `Your last changes to ${name}: ${status.slow ? AUTOSAVE_TEXT.slow : AUTOSAVE_TEXT.saving}`;
  if (status.kind === 'conflict') return `Your last changes to ${name}: ${status.text}`;
  return pending === 'unconfirmed'
    ? `We could not confirm that your last changes to ${name}, were saved.`
    : `Your last changes to ${name}, are not saved.`;
}

/** The titles come from the server: lib/pif/steps.ts would bring the validation library (and its eval) here. */
export function UnsavedChangesNotice({ titles }: { titles: Record<number, string> }) {
  const { steps, removed } = useRegistry();
  return (
    // Always in the page, so that screen readers know the live region before it has content.
    <div aria-live="polite" className="max-w-7xl text-sm">
      {steps.length > 0 && (
        <ul
          data-testid="unsaved-notice"
          className="mb-5 flex flex-col gap-3 rounded-md border border-red-700/30 bg-red-50 p-3 text-red-900"
        >
          {steps.map((s) => (
            <li key={s.key} className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                {stepText(s, titles[s.step] ?? '')}
                {s.snapshot.status.kind === 'identity' && ` ${s.snapshot.status.text}`}
              </span>
              {s.snapshot.status.kind !== 'conflict' && s.snapshot.status.kind !== 'saving' && (
                <button type="button" className="underline" onClick={() => void tabRegistry().retry(s.key)}>
                  Try again
                </button>
              )}
              <Link className="underline" href={`/dashboard/pifs/${s.recordId}/${s.step}`}>
                Return to the step
              </Link>
            </li>
          ))}
        </ul>
      )}
      {removed && (
        <p
          data-testid="unsaved-removed"
          className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900"
        >
          {AUTOSAVE_TEXT.removed}
          <button type="button" className="underline" onClick={() => tabRegistry().dismissRemoved()}>
            Dismiss
          </button>
        </p>
      )}
    </div>
  );
}

/**
 * For a form that ends the current identity (sign-out, change of organisation). Open saves get a
 * short time to finish; if something is still not confirmed, the customer decides. Before the form
 * is submitted every engine is closed, so old text can never be sent under the next identity. A
 * save that was already sent is not recalled, and the question says so.
 */
export function useLeaveGuard() {
  const [phase, setPhase] = useState<'idle' | 'finishing' | 'unsaved' | 'unconfirmed'>('idle');
  const form = useRef<HTMLFormElement | null>(null);
  const submitter = useRef<HTMLElement | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const passed = useRef(false);
  const asking = phase === 'unsaved' || phase === 'unconfirmed';

  useEffect(() => {
    if (asking) dialog.current?.showModal();
  }, [asking]);

  const leave = () => {
    if (!form.current?.isConnected) return; // the customer has opened another page meanwhile
    tabRegistry().closeAll();
    passed.current = true;
    setPhase('idle');
    form.current.requestSubmit(submitter.current);
  };

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    if (passed.current) {
      passed.current = false;
      return;
    }
    const r = tabRegistry();
    if (r.pending() === 'none') {
      r.closeAll();
      return;
    }
    e.preventDefault();
    if (phase !== 'idle') return;
    form.current = e.currentTarget;
    submitter.current = (e.nativeEvent as SubmitEvent).submitter;
    setPhase('finishing');
    let timer: ReturnType<typeof setTimeout>;
    const wait = new Promise((resolve) => (timer = setTimeout(resolve, LEAVE_WAIT_MS)));
    void Promise.race([r.flushAll(), wait]).then(() => {
      clearTimeout(timer);
      const left = r.pending();
      if (left === 'none') leave();
      else setPhase(left);
    });
  };

  const question = (
    <>
      <span aria-live="polite" className={phase === 'finishing' ? 'text-xs text-muted' : 'sr-only'}>
        {phase === 'finishing' && AUTOSAVE_TEXT.leaveFinishing}
      </span>
      {asking && (
        <dialog
          ref={dialog}
          aria-label="Unsaved changes"
          onClose={() => setPhase('idle')}
          className="m-auto max-w-md rounded-lg border border-line bg-surface p-6 text-left text-sm text-ink backdrop:bg-plum-900/50"
        >
          <p>{phase === 'unconfirmed' ? AUTOSAVE_TEXT.leaveUnconfirmed : AUTOSAVE_TEXT.leaveUnsaved}</p>
          <div className="mt-4 flex flex-wrap justify-end gap-3">
            <button type="button" className={buttonClass('primary')} onClick={() => dialog.current?.close()}>
              Stay
            </button>
            <button type="button" className={buttonClass('danger')} onClick={leave}>
              Continue without saving
            </button>
          </div>
        </dialog>
      )}
    </>
  );
  return { onSubmit, question };
}

export function SignOutForm({ action }: { action: () => Promise<void> }) {
  const guard = useLeaveGuard();
  return (
    <form action={action} onSubmit={guard.onSubmit} className="flex items-center gap-2">
      <button
        type="submit"
        className="rounded-md px-2 py-1.5 text-plum-800 underline-offset-2 hover:bg-plum-50 hover:underline"
      >
        Sign out
      </button>
      {guard.question}
    </form>
  );
}
