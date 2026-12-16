'use client';

import { useActionState, useState } from 'react';
import type { AuthState } from '@/app/(auth)/actions';

type Field = { name: string; label: string; type: string; autoComplete: string };

export function AuthForm({
  action,
  fields,
  submitLabel,
}: {
  action: (state: AuthState, form: FormData) => Promise<AuthState>;
  fields: Field[];
  submitLabel: string;
}) {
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
    <form action={formAction} className="flex flex-col gap-4">
      {fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1 text-sm font-medium">
          {f.label}
          <input
            name={f.name}
            type={f.type}
            autoComplete={f.autoComplete}
            required
            defaultValue={f.type === 'password' ? undefined : kept[f.name]}
            className="rounded-md border border-ink/20 bg-white px-3 py-2 font-normal outline-none focus:border-moss focus:ring-2 focus:ring-moss/30"
          />
        </label>
      ))}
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
      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-ink px-4 py-2 text-paper hover:bg-ink/90 disabled:opacity-60"
      >
        {pending ? 'Please wait…' : submitLabel}
      </button>
    </form>
  );
}
