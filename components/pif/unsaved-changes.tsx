'use client';

/**
 * WP1: unsaved PIF text outside its form (specification §3.7, §3.8, §5.1). The notice names the
 * step only and never shows the text itself.
 */
import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { SignOutIcon } from '@/components/ui/icons';
import { buttonClass } from '@/components/ui/form';
import { useT } from '@/lib/i18n/client';
import type { Translate } from '@/lib/i18n/translate';
import { AUTOSAVE_TEXT } from '@/lib/pif/autosave';
import { AutosaveRegistry, tabRegistry, type UnsavedStep } from '@/lib/pif/autosave-registry';
import { message } from './messages';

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

function stepText(t: Translate, { step, snapshot: { status, pending } }: UnsavedStep, title: string) {
  const state = (text: string) => t('Your last changes to step {step}, {title}: {state}', { step, title, state: text });
  if (status.kind === 'saving') return state(status.slow ? t(AUTOSAVE_TEXT.slow) : t(AUTOSAVE_TEXT.saving));
  if (status.kind === 'conflict') return state(message(t, status.text));
  return pending === 'unconfirmed'
    ? t('We could not confirm that your last changes to step {step}, {title}, were saved.', { step, title })
    : t('Your last changes to step {step}, {title}, are not saved.', { step, title });
}

/** The titles come from the server: lib/pif/steps.ts would bring the validation library (and its eval) here. */
export function UnsavedChangesNotice({ titles }: { titles: Record<number, string> }) {
  const t = useT();
  const { steps, removed } = useRegistry();
  return (
    // Always in the page, so that screen readers know the live region before it has content.
    <div aria-live="polite" className="text-sm">
      {steps.length > 0 && (
        <ul
          data-testid="unsaved-notice"
          className="mt-6 flex flex-col gap-3 rounded-lg border border-red-700/30 bg-red-50 p-4 text-red-900"
        >
          {steps.map((s) => (
            <li key={s.key} className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                {stepText(t, s, titles[s.step] ?? '')}
                {s.snapshot.status.kind === 'identity' && ` ${message(t, s.snapshot.status.text)}`}
              </span>
              {s.snapshot.status.kind !== 'conflict' && s.snapshot.status.kind !== 'saving' && (
                <button type="button" className="underline" onClick={() => void tabRegistry().retry(s.key)}>
                  {t('Try again')}
                </button>
              )}
              <Link className="underline" href={`/dashboard/pifs/${s.recordId}/${s.step}`}>
                {t('Return to the step')}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {removed && (
        <p
          data-testid="unsaved-removed"
          className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-amber-50 p-4 text-amber-900"
        >
          {t(AUTOSAVE_TEXT.removed)}
          <button type="button" className="underline" onClick={() => tabRegistry().dismissRemoved()}>
            {t('Dismiss')}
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
  const t = useT();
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
      <span aria-live="polite" className={phase === 'finishing' ? 'text-sm text-muted' : 'sr-only'}>
        {phase === 'finishing' && t(AUTOSAVE_TEXT.leaveFinishing)}
      </span>
      {asking && (
        <dialog
          ref={dialog}
          aria-label={t('Unsaved changes')}
          onClose={() => setPhase('idle')}
          className="m-auto max-w-md rounded-2xl border border-line bg-surface p-6 text-left text-sm text-ink backdrop:bg-plum-900/50"
        >
          <p>{phase === 'unconfirmed' ? t(AUTOSAVE_TEXT.leaveUnconfirmed) : t(AUTOSAVE_TEXT.leaveUnsaved)}</p>
          <div className="mt-4 flex flex-wrap justify-end gap-3">
            <button type="button" className={buttonClass('primary')} onClick={() => dialog.current?.close()}>
              {t('Stay')}
            </button>
            <button type="button" className={buttonClass('danger')} onClick={leave}>
              {t('Continue without saving')}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
  return { onSubmit, question };
}

/** The sign-out button of the dark sidebar. */
export function SignOutForm({ action }: { action: () => Promise<void> }) {
  const t = useT();
  const guard = useLeaveGuard();
  return (
    <form action={action} onSubmit={guard.onSubmit}>
      <button
        type="submit"
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-night-text hover:bg-night-raised hover:text-white"
      >
        <SignOutIcon className="h-4.5 w-4.5 shrink-0 text-night-muted" />
        {t('Sign out')}
      </button>
      {guard.question}
    </form>
  );
}
