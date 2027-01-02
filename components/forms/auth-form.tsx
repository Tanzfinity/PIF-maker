'use client';

import { useActionState, useState, type ReactNode } from 'react';
import type { AuthState } from '@/app/(auth)/actions';
import { Button, controlClass } from '@/components/ui/form';
import { useT } from '@/lib/i18n/client';

type Field = { name: string; label: string; type: string; autoComplete: string };

/** The page title and one line of explanation above an account form. */
export function AuthHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="flex flex-col gap-2">
      <h1 className="text-[1.625rem] leading-tight sm:text-[1.875rem]">{title}</h1>
      {children && <p className="text-muted">{children}</p>}
    </header>
  );
}

/** Labels arrive translated; the server action returns translated messages. */
export function AuthForm({
  action,
  fields,
  submitLabel,
  afterFields,
}: {
  action: (state: AuthState, form: FormData) => Promise<AuthState>;
  fields: Field[];
  submitLabel: string;
  /** Presentation only: content shown under the last field (for example a "Forgot password?" link). */
  afterFields?: ReactNode;
}) {
  const t = useT();
  // React resets the form after every action. Keep what the person typed in non-secret fields
  // (e-mail, business name) so a failed attempt does not clear them; passwords are always cleared.
  const [kept, setKept] = useState<Record<string, string>>({});
  const [state, formAction, pending] = useActionState(async (prev: AuthState, form: FormData) => {
    const values: Record<string, string> = {};
    for (const f of fields) {
      const v = form.get(f.name);
      if (f.type !== 'password' && typeof v === 'string') values[f.name] = v;
    }
    setKept(values);
    return action(prev, form);
  }, undefined);
  return (
    <form action={formAction} className="flex flex-col gap-5">
      {fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1.5 text-sm font-medium">
          {f.label}
          <input
            name={f.name}
            type={f.type}
            autoComplete={f.autoComplete}
            required
            defaultValue={f.type === 'password' ? undefined : kept[f.name]}
            className={controlClass}
          />
        </label>
      ))}
      {afterFields}
      {state?.error && (
        <p role="alert" className="text-red-800">
          {state.error}
        </p>
      )}
      {state?.message && (
        <p role="status" className="rounded-xl bg-sage-100 px-4 py-3 text-sage-800">
          {state.message}
        </p>
      )}
      <Button disabled={pending} className="py-2.5!">
        {pending ? t('Please wait…') : submitLabel}
      </Button>
    </form>
  );
}
