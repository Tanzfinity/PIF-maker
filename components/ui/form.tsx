/** Small form primitives in the PIF Studio style (CLAUDE.md §13). Server-safe: no hooks. */
import type { ComponentProps, ReactNode } from 'react';

const control =
  'rounded-md border border-ink/20 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-moss focus:ring-2 focus:ring-moss/30 disabled:bg-paper disabled:text-ink/60';

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      {children}
      {hint && <span className="text-xs font-normal text-ink/60">{hint}</span>}
    </label>
  );
}

export function Input(props: ComponentProps<'input'>) {
  return <input {...props} className={`${control} ${props.className ?? ''}`} />;
}

export function Textarea(props: ComponentProps<'textarea'>) {
  return <textarea rows={4} {...props} className={`${control} ${props.className ?? ''}`} />;
}

export function Select(props: ComponentProps<'select'>) {
  return <select {...props} className={`${control} ${props.className ?? ''}`} />;
}

export function Button({
  variant = 'primary',
  ...props
}: ComponentProps<'button'> & { variant?: 'primary' | 'secondary' | 'danger' }) {
  const styles = {
    primary: 'bg-ink text-paper hover:bg-ink/90',
    secondary: 'border border-ink/20 bg-white hover:bg-sage',
    danger: 'border border-red-700/40 bg-white text-red-800 hover:bg-red-50',
  }[variant];
  return (
    <button
      type="submit"
      {...props}
      className={`rounded-md px-4 py-2 text-sm disabled:opacity-60 ${styles} ${props.className ?? ''}`}
    />
  );
}

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-lg border border-ink/10 bg-white p-6">
      {(title || actions) && (
        <div className="mb-4 flex items-center justify-between gap-4">
          {title && <h2 className="font-medium">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

const TONES = {
  neutral: 'border-ink/20 bg-paper text-ink',
  warning: 'border-amber-700/30 bg-amber-50 text-amber-900',
  info: 'border-moss/40 bg-sage text-ink',
  alert: 'border-red-700/30 bg-red-50 text-red-900',
} as const;

export function Badge({ tone = 'neutral', children }: { tone?: keyof typeof TONES; children: ReactNode }) {
  return (
    <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONES[tone]}`}>
      {children}
    </span>
  );
}

export function PageTitle({ children, description }: { children: ReactNode; description?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h1 className="text-2xl font-semibold">{children}</h1>
      {description && <p className="text-sm text-ink/70">{description}</p>}
    </div>
  );
}

export function ReadOnlyNotice() {
  return (
    <p role="note" className="rounded-md border border-ink/10 bg-paper px-3 py-2 text-sm text-ink/70">
      You have view-only access to this organisation.
    </p>
  );
}
