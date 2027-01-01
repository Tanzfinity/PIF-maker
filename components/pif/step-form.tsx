'use client';

import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { saveSection } from '@/app/(dashboard)/dashboard/_actions/pif';
import { AUTOSAVE_TEXT, SectionAutosave, type SaveAttempt, type SaveIdentity } from '@/lib/pif/autosave';
import { tabRegistry } from '@/lib/pif/autosave-registry';
import { parseClaimCategories } from '@/lib/pif/claims';

export type FieldDef = {
  name: string;
  label: string;
  kind: 'text' | 'textarea' | 'select' | 'checkboxes' | 'confirm';
  maxLength: number;
  hint?: string;
  options?: { value: string; label: string }[];
  /** For kind 'confirm': the value stored while the box is ticked ('' when not ticked). */
  confirmValue?: string;
};

const control =
  'rounded-md border border-line-strong bg-white px-3 py-2 text-sm font-normal outline-none focus:border-plum-600 focus:ring-2 focus:ring-lavender disabled:bg-canvas disabled:text-muted';

const send = (a: SaveAttempt, repeat: boolean) => saveSection({ ...a, repeat });
const time = (at: string) =>
  new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * One wizard step with autosave (WP1). The rules are in lib/pif/autosave.ts: saves are sequential
 * and carry the revision this browser last saw; if anyone else saved meanwhile the server refuses
 * (CONFLICT) and autosave stops, keeping the typed text on screen. The engine belongs to the
 * person and organisation that opened the form and outlives this component.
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
}) {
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
  const fieldError = (name: string, label: string) =>
    state.kind === 'refused' && state.field === name
      ? state.text.replace(/^[^:]*:\s*/, `${label}: `)
      : initialErrors[name] && !edited.has(name)
        ? initialErrors[name].replace(/^[^:]*:\s*/, `${label}: `)
        : null;

  return (
    <div className="flex flex-col gap-4" data-testid={`step-form-${step}`}>
      {fields.map((f) =>
        f.kind === 'confirm' ? (
          <div key={f.name} className="flex flex-col gap-1 text-sm" data-testid={`field-${f.name}`}>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                name={f.name}
                className="mt-1"
                checked={!!f.confirmValue && data[f.name] === f.confirmValue}
                disabled={!editable || state.kind === 'closed'}
                onChange={(e) => {
                  onChange(f.name, e.target.checked ? (f.confirmValue ?? '') : '');
                  flush();
                }}
              />
              <span>{f.label}</span>
            </label>
            {f.hint && <span className="text-xs text-muted">{f.hint}</span>}
          </div>
        ) : f.kind === 'checkboxes' ? (
          <fieldset key={f.name} className="flex flex-col gap-1 text-sm font-medium" data-testid={`field-${f.name}`}>
            <legend className="mb-1">{f.label}</legend>
            <div className="grid gap-1 sm:grid-cols-2">
              {f.options?.map((o) => {
                const selected = parseClaimCategories(data[f.name] ?? '') as string[];
                return (
                  <label key={o.value} className="flex items-center gap-2 font-normal">
                    <input
                      type="checkbox"
                      name={`${f.name}:${o.value}`}
                      checked={selected.includes(o.value)}
                      disabled={!editable || state.kind === 'closed'}
                      onChange={(e) => {
                        const next = e.target.checked ? [...selected, o.value] : selected.filter((v) => v !== o.value);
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
            {f.hint && <span className="text-xs font-normal text-muted">{f.hint}</span>}
          </fieldset>
        ) : (
          <label key={f.name} className="flex flex-col gap-1 text-sm font-medium">
            {f.label}
            {f.kind === 'textarea' ? (
              <textarea
                name={f.name}
                rows={f.maxLength > 2000 ? 6 : 3}
                className={control}
                value={data[f.name] ?? ''}
                maxLength={f.maxLength}
                disabled={!editable || state.kind === 'closed'}
                aria-invalid={fieldError(f.name, f.label) ? true : undefined}
                onChange={(e) => onChange(f.name, e.target.value)}
                onBlur={onBlur}
              />
            ) : f.kind === 'select' ? (
              <select
                name={f.name}
                className={control}
                value={data[f.name] ?? ''}
                disabled={!editable || state.kind === 'closed'}
                onChange={(e) => {
                  onChange(f.name, e.target.value);
                  flush();
                }}
              >
                <option value="">Not selected</option>
                {f.options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                name={f.name}
                className={control}
                value={data[f.name] ?? ''}
                maxLength={f.maxLength}
                disabled={!editable || state.kind === 'closed'}
                aria-invalid={fieldError(f.name, f.label) ? true : undefined}
                onChange={(e) => onChange(f.name, e.target.value)}
                onBlur={onBlur}
              />
            )}
            {f.hint && <span className="text-xs font-normal text-muted">{f.hint}</span>}
            {fieldError(f.name, f.label) && (
              <span role="alert" className="text-xs font-normal text-red-700" data-testid={`field-error-${f.name}`}>
                {fieldError(f.name, f.label)}
              </span>
            )}
          </label>
        ),
      )}
      {/* Also in a read-only form (role changed, PIF archived) that holds text which is not saved. */}
      {(editable || pending !== 'none') && (
        <div aria-live="polite" className="min-h-5 text-xs" data-testid="autosave-status">
          {state.kind === 'queued' && <span className="text-muted">{AUTOSAVE_TEXT.queued}</span>}
          {state.kind === 'saving' && (
            <span className="text-muted">{state.slow ? AUTOSAVE_TEXT.slow : AUTOSAVE_TEXT.saving}</span>
          )}
          {state.kind === 'saved' && (
            <span className="text-sage-800">
              All changes saved at {time(state.at)}
              {state.completeness === 'pending' && `. ${AUTOSAVE_TEXT.completenessPending}`}
            </span>
          )}
          {state.kind === 'closed' && <span className="text-muted">{AUTOSAVE_TEXT.closed}</span>}
          {(state.kind === 'refused' || state.kind === 'unknown' || state.kind === 'identity') && (
            <span role="alert" className="text-red-700">
              {state.text}{' '}
              {state.kind === 'identity' && state.reason === 'signed_out' && (
                <>
                  <a className="underline" href="/sign-in" target="_blank" rel="noopener">
                    Sign in (new tab)
                  </a>{' '}
                </>
              )}
              <button type="button" className="underline" onClick={flush}>
                Try again
              </button>
            </span>
          )}
        </div>
      )}
      {state.kind === 'conflict' && (
        <div
          role="alert"
          className="rounded-md border border-red-700/30 bg-red-50 p-3 text-sm text-red-900"
          data-testid="conflict"
        >
          <p>{state.text}</p>
          <p className="mt-1">Autosave is paused. Copy anything you want to keep from the form, then reload.</p>
          <button
            type="button"
            className="mt-2 rounded-md border border-red-700/40 bg-white px-3 py-1"
            onClick={() => {
              // The customer's choice: this text is discarded, so the browser does not warn again.
              autosave.close();
              window.location.reload();
            }}
          >
            Reload the latest version
          </button>
        </div>
      )}
    </div>
  );
}
