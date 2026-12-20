'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { saveSection } from '@/app/(dashboard)/dashboard/_actions/pif';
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

type SaveState =
  | { kind: 'idle' }
  | { kind: 'dirty' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: string }
  | { kind: 'error'; text: string; field?: string }
  | { kind: 'conflict'; text: string };

const AUTOSAVE_MS = 1200;
const control =
  'rounded-md border border-line-strong bg-white px-3 py-2 text-sm font-normal outline-none focus:border-plum-600 focus:ring-2 focus:ring-lavender disabled:bg-ivory disabled:text-muted';

/**
 * One wizard step with autosave. Saves are sequential and carry the revision this browser last
 * saw; if anyone else saved meanwhile, the server refuses (CONFLICT) and autosave stops, keeping
 * the typed text on screen so nothing is lost or silently overwritten.
 */
export function StepForm({
  recordId,
  step,
  fields,
  initialData,
  initialRevision,
  editable,
  initialErrors = {},
}: {
  recordId: string;
  step: number;
  fields: FieldDef[];
  initialData: Record<string, string>;
  initialRevision: number;
  editable: boolean;
  /** D44 / S3-U4: saved values a PIF cannot print, by field (shown until the field is edited). */
  initialErrors?: Record<string, string>;
}) {
  const [edited, setEdited] = useState<ReadonlySet<string>>(() => new Set());
  const [data, setData] = useState(initialData);
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const revision = useRef(initialRevision);
  const latest = useRef(data);
  const dirty = useRef(false);
  const inFlight = useRef(false);
  const blocked = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current || inFlight.current || blocked.current) return;
    inFlight.current = true;
    let savedAt: string | null = null;
    // Sequential saves: keep going while the user typed during the previous save.
    while (dirty.current && !blocked.current) {
      dirty.current = false;
      setState({ kind: 'saving' });
      const payload = Object.fromEntries(Object.entries(latest.current).filter(([, v]) => v !== ''));
      const res = await saveSection({ recordId, step, revision: revision.current, data: payload });
      if (res.ok) {
        revision.current = res.revision;
        savedAt = res.savedAt;
      } else if (res.conflict) {
        blocked.current = true;
        setState({ kind: 'conflict', text: res.error });
        savedAt = null;
      } else {
        dirty.current = true;
        setState({ kind: 'error', text: res.error, field: res.field });
        savedAt = null;
        break;
      }
    }
    inFlight.current = false;
    if (savedAt) {
      setState({
        kind: 'saved',
        at: new Date(savedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      });
    }
  }, [recordId, step]);

  const onChange = (name: string, value: string) => {
    const next = { ...latest.current, [name]: value };
    latest.current = next;
    setData(next);
    if (!edited.has(name)) setEdited((prev) => new Set(prev).add(name));
    dirty.current = true;
    if (!blocked.current) setState({ kind: 'dirty' });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), AUTOSAVE_MS);
  };

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current || inFlight.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      // Leaving the step inside the app: save what is pending.
      void flush();
    };
  }, [flush]);

  /**
   * D44: the save error that belongs to one field, labelled as this form labels it; otherwise the
   * S3-U4 notice for a saved value a PIF cannot print, until the customer edits that field.
   */
  const fieldError = (name: string, label: string) =>
    state.kind === 'error' && state.field === name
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
                disabled={!editable}
                onChange={(e) => {
                  onChange(f.name, e.target.checked ? (f.confirmValue ?? '') : '');
                  void flush();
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
                      disabled={!editable}
                      onChange={(e) => {
                        const next = e.target.checked ? [...selected, o.value] : selected.filter((v) => v !== o.value);
                        const ordered = (f.options ?? []).map((x) => x.value).filter((v) => next.includes(v));
                        onChange(f.name, ordered.join(','));
                        void flush();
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
                disabled={!editable}
                aria-invalid={fieldError(f.name, f.label) ? true : undefined}
                onChange={(e) => onChange(f.name, e.target.value)}
                onBlur={() => void flush()}
              />
            ) : f.kind === 'select' ? (
              <select
                name={f.name}
                className={control}
                value={data[f.name] ?? ''}
                disabled={!editable}
                onChange={(e) => {
                  onChange(f.name, e.target.value);
                  void flush();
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
                disabled={!editable}
                aria-invalid={fieldError(f.name, f.label) ? true : undefined}
                onChange={(e) => onChange(f.name, e.target.value)}
                onBlur={() => void flush()}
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
      {editable && (
        <div aria-live="polite" className="min-h-5 text-xs" data-testid="autosave-status">
          {state.kind === 'dirty' && <span className="text-muted">Unsaved changes…</span>}
          {state.kind === 'saving' && <span className="text-muted">Saving…</span>}
          {state.kind === 'saved' && <span className="text-sage-800">All changes saved at {state.at}</span>}
          {state.kind === 'error' && (
            <span role="alert" className="text-red-700">
              {state.text}{' '}
              <button type="button" className="underline" onClick={() => void flush()}>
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
            onClick={() => window.location.reload()}
          >
            Reload the latest version
          </button>
        </div>
      )}
    </div>
  );
}
