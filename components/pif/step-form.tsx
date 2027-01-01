'use client';

import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { saveSection } from '@/app/(dashboard)/dashboard/_actions/pif';
import { formatDateTime } from '@/components/dashboard/format';
import { buttonClass, controlClass } from '@/components/ui/form';
import { useT } from '@/lib/i18n/client';
import { intlLocale } from '@/lib/i18n/locales';
import { AUTOSAVE_TEXT, SectionAutosave, type SaveAttempt, type SaveIdentity } from '@/lib/pif/autosave';
import { tabRegistry } from '@/lib/pif/autosave-registry';
import { parseClaimCategories } from '@/lib/pif/claims';
import { message } from './messages';
import { NoteList } from './note-list';
import { StepFooter, type StepLinks } from './step-footer';
import type { Note } from './step-notes';

export type FieldDef = {
  name: string;
  label: string;
  kind: 'text' | 'textarea' | 'select' | 'checkboxes' | 'confirm';
  maxLength: number;
  hint?: string;
  options?: { value: string; label: string }[];
  /** For kind 'confirm': the value stored while the box is ticked ('' when not ticked). */
  confirmValue?: string;
  /** Takes the whole width of the form; other fields stand in two columns on wide screens. */
  wide?: boolean;
  /** Missing items this field answers, shown until the customer fills it in. */
  notes?: Note[];
};

const send = (a: SaveAttempt, repeat: boolean) => saveSection({ ...a, repeat });
/**
 * One wizard step with autosave (WP1). The rules are in lib/pif/autosave.ts: saves are sequential
 * and carry the revision this browser last saw; if anyone else saved meanwhile the server refuses
 * (CONFLICT) and autosave stops, keeping the typed text on screen. The engine belongs to the
 * person and organisation that opened the form and outlives this component.
 * All texts in `fields` and `initialErrors` arrive translated.
 */
export function StepForm({
  identity,
  recordId,
  step,
  fields,
  initialData,
  initialRevision,
  editable,
  initialErrors = {},
  links,
  lastSaved,
  children,
  childrenFirst = false,
}: {
  /** Who opened the form; sent with every save and checked by the server. */
  identity: SaveIdentity;
  recordId: string;
  step: number;
  fields: FieldDef[];
  initialData: Record<string, string>;
  initialRevision: number;
  editable: boolean;
  /** D44 / S3-U4: saved values a PIF cannot print, by field (shown until the field is edited). */
  initialErrors?: Record<string, string>;
  links: StepLinks;
  /** When anything in this PIF was last saved. */
  lastSaved?: string | null;
  /** The rest of the step (documents, ingredients), between the fields and the footer. */
  children?: ReactNode;
  /** The documents are the main part of the step, so they come before the fields. */
  childrenFirst?: boolean;
}) {
  const t = useT();
  const [autosave] = useState(() => {
    const target = { ...identity, recordId, step };
    return typeof window === 'undefined'
      ? new SectionAutosave(target, initialData, initialRevision, send)
      : tabRegistry().open(target, initialData, initialRevision, send);
  });
  const {
    data,
    edited,
    status: state,
    pending,
  } = useSyncExternalStore(autosave.subscribe, autosave.getSnapshot, autosave.getSnapshot);
  const flush = () => void autosave.flush();
  const onChange = (name: string, value: string) => autosave.edit(name, value);
  // Only newly typed text is sent on leaving a field: a retry here would replace the message, and
  // the link or button in it, while it is being clicked.
  const onBlur = () => {
    if (state.kind === 'queued') flush();
  };

  // A page refresh (or Back) can bring newer or older text; the engine decides.
  useLayoutEffect(() => autosave.adopt(initialRevision, initialData), [autosave, initialRevision, initialData]);

  useEffect(() => {
    tabRegistry().keepOnly(identity);
    // Leaving the step inside the app: the returned function saves what is pending.
    return tabRegistry().show(autosave);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the form is keyed by identity
  }, [autosave]);

  /**
   * D44: the save error that belongs to one field, labelled as this form labels it; otherwise the
   * S3-U4 notice for a saved value a PIF cannot print, until the customer edits that field.
   */
  const fieldError = (name: string, label: string) => {
    const text =
      state.kind === 'refused' && state.field === name
        ? state.text
        : initialErrors[name] && !edited.has(name)
          ? initialErrors[name]
          : null;
    return text && message(t, text.replace(/^[^:]*:\s*/, `${label}: `));
  };
  /** Gone as soon as something is entered; the checker looks again after the save. */
  const openNotes = (f: FieldDef) => (edited.has(f.name) && data[f.name] ? [] : (f.notes ?? []));
  const notesId = (f: FieldDef) => (openNotes(f).length ? `notes-${step}-${f.name}` : undefined);
  const disabled = !editable || state.kind === 'closed';
  const problem =
    state.kind === 'refused' || state.kind === 'unknown' || state.kind === 'identity' || state.kind === 'conflict';
  const lastSavedText = lastSaved && t('Last saved {date}', { date: formatDateTime(t.locale, lastSaved) });

  const form = fields.length > 0 && (
    <div className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-2">
      {fields.map((f) => (
        <div key={f.name} className={`flex min-w-0 flex-col gap-1.5 ${f.wide ? 'lg:col-span-2' : ''}`}>
          {f.kind === 'confirm' ? (
            <div className="flex flex-col gap-1" data-testid={`field-${f.name}`}>
              <label className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  name={f.name}
                  className="mt-1"
                  checked={!!f.confirmValue && data[f.name] === f.confirmValue}
                  disabled={disabled}
                  onChange={(e) => {
                    onChange(f.name, e.target.checked ? (f.confirmValue ?? '') : '');
                    flush();
                  }}
                />
                <span>{f.label}</span>
              </label>
              {f.hint && <span className="text-[0.8125rem] text-muted">{f.hint}</span>}
            </div>
          ) : f.kind === 'checkboxes' ? (
            <fieldset className="flex flex-col gap-1.5" data-testid={`field-${f.name}`}>
              <legend className="mb-1 font-medium">{f.label}</legend>
              {f.hint && <span className="text-[0.8125rem] text-muted">{f.hint}</span>}
              <div className="mt-1 grid gap-x-8 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
                {f.options?.map((o) => {
                  const selected = parseClaimCategories(data[f.name] ?? '') as string[];
                  return (
                    <label key={o.value} className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        name={`${f.name}:${o.value}`}
                        className="mt-1"
                        checked={selected.includes(o.value)}
                        disabled={disabled}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...selected, o.value]
                            : selected.filter((v) => v !== o.value);
                          const ordered = (f.options ?? []).map((x) => x.value).filter((v) => next.includes(v));
                          onChange(f.name, ordered.join(','));
                          flush();
                        }}
                      />
                      {o.label}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : (
            <label className="flex flex-col gap-1.5 font-medium">
              {f.label}
              {f.kind === 'textarea' ? (
                <textarea
                  name={f.name}
                  rows={f.wide ? 5 : 4}
                  className={controlClass}
                  value={data[f.name] ?? ''}
                  maxLength={f.maxLength}
                  disabled={disabled}
                  aria-invalid={fieldError(f.name, f.label) ? true : undefined}
                  aria-describedby={notesId(f)}
                  onChange={(e) => onChange(f.name, e.target.value)}
                  onBlur={onBlur}
                />
              ) : f.kind === 'select' ? (
                <select
                  name={f.name}
                  className={controlClass}
                  value={data[f.name] ?? ''}
                  disabled={disabled}
                  aria-describedby={notesId(f)}
                  onChange={(e) => {
                    onChange(f.name, e.target.value);
                    flush();
                  }}
                >
                  <option value="">{t('Not selected')}</option>
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  name={f.name}
                  className={controlClass}
                  value={data[f.name] ?? ''}
                  maxLength={f.maxLength}
                  disabled={disabled}
                  aria-invalid={fieldError(f.name, f.label) ? true : undefined}
                  aria-describedby={notesId(f)}
                  onChange={(e) => onChange(f.name, e.target.value)}
                  onBlur={onBlur}
                />
              )}
              {f.hint && <span className="text-[0.8125rem] font-normal text-muted">{f.hint}</span>}
              {fieldError(f.name, f.label) && (
                <span
                  role="alert"
                  className="text-[0.8125rem] font-normal text-red-700"
                  data-testid={`field-error-${f.name}`}
                >
                  {fieldError(f.name, f.label)}
                </span>
              )}
            </label>
          )}
          <NoteList id={notesId(f)} notes={openNotes(f)} />
        </div>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-8" data-testid={`step-form-${step}`}>
      {childrenFirst && children}
      {form}
      {!childrenFirst && children}
      <StepFooter {...links} problem={problem}>
        {/* Also in a read-only form (role changed, PIF archived) that holds text which is not saved. */}
        {editable || pending !== 'none' ? (
          <div aria-live="polite" className="min-h-5 text-sm" data-testid="autosave-status">
            {state.kind === 'idle' && <span className="text-muted">{lastSavedText}</span>}
            {state.kind === 'queued' && <span className="text-muted">{t(AUTOSAVE_TEXT.queued)}</span>}
            {state.kind === 'saving' && (
              <span className="text-muted">{state.slow ? t(AUTOSAVE_TEXT.slow) : t(AUTOSAVE_TEXT.saving)}</span>
            )}
            {state.kind === 'saved' && (
              <span className="text-sage-800">
                {t('All changes saved at {time}', {
                  time: new Date(state.at).toLocaleTimeString(intlLocale(t.locale), {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  }),
                })}
                {state.completeness === 'pending' && `. ${t(AUTOSAVE_TEXT.completenessPending)}`}
              </span>
            )}
            {state.kind === 'closed' && <span className="text-muted">{t(AUTOSAVE_TEXT.closed)}</span>}
            {(state.kind === 'refused' || state.kind === 'unknown' || state.kind === 'identity') && (
              <span role="alert" className="text-red-700">
                {message(t, state.text)}{' '}
                {state.kind === 'identity' && state.reason === 'signed_out' && (
                  <>
                    <a className="underline" href="/sign-in" target="_blank" rel="noopener">
                      {t('Sign in (new tab)')}
                    </a>{' '}
                  </>
                )}
                <button type="button" className="underline" onClick={flush}>
                  {t('Try again')}
                </button>
              </span>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted">{lastSavedText}</p>
        )}
        {state.kind === 'conflict' && (
          <div
            role="alert"
            className="rounded-lg border border-red-700/30 bg-red-50 p-4 text-left text-sm text-red-900"
            data-testid="conflict"
          >
            <p>{message(t, state.text)}</p>
            <p className="mt-1">
              {t('Autosave is paused. Copy anything you want to keep from the form, then reload.')}
            </p>
            <button
              type="button"
              className={buttonClass('danger', 'mt-3')}
              onClick={() => {
                // The customer's choice: this text is discarded, so the browser does not warn again.
                autosave.close();
                window.location.reload();
              }}
            >
              {t('Reload the latest version')}
            </button>
          </div>
        )}
      </StepFooter>
    </div>
  );
}
