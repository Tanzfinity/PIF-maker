/**
 * Small UI primitives in the PIF Studio "Editorial Luxury" style (docs/design/visual-identity.md).
 * Server-safe: no hooks. Colours come only from the tokens in app/globals.css.
 */
import type { ComponentProps, ReactNode } from 'react';
import { Breadcrumbs, type Crumb } from './breadcrumbs';

export const controlClass =
  'rounded-md border border-line-strong bg-surface px-3 py-2 text-sm font-normal text-ink outline-none transition-colors placeholder:text-muted focus:border-plum-600 focus:ring-2 focus:ring-lavender disabled:bg-ivory disabled:text-muted';

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
      {label}
      {children}
      {hint && <span className="text-xs font-normal text-muted">{hint}</span>}
    </label>
  );
}

export function Input(props: ComponentProps<'input'>) {
  return <input {...props} className={`${controlClass} ${props.className ?? ''}`} />;
}

export function Textarea(props: ComponentProps<'textarea'>) {
  return <textarea rows={4} {...props} className={`${controlClass} ${props.className ?? ''}`} />;
}

export function Select(props: ComponentProps<'select'>) {
  return <select {...props} className={`${controlClass} ${props.className ?? ''}`} />;
}

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'border border-plum-700 bg-plum-700 text-white hover:border-plum-800 hover:bg-plum-800',
  secondary: 'border border-line-strong bg-surface text-plum-900 hover:bg-plum-50',
  danger: 'border border-red-700/50 bg-surface text-red-800 hover:bg-red-50',
  ghost: 'border border-transparent text-plum-700 hover:bg-plum-50',
};

/** Shared by <Button> and <ButtonLink> so links that act as buttons look identical. */
export function buttonClass(variant: ButtonVariant = 'primary', extra = '') {
  return `inline-flex items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors disabled:opacity-60 ${BUTTON_VARIANTS[variant]} ${extra}`;
}

export function Button({ variant = 'primary', ...props }: ComponentProps<'button'> & { variant?: ButtonVariant }) {
  return <button type="submit" {...props} className={buttonClass(variant, props.className ?? '')} />;
}

export function Card({
  title,
  children,
  actions,
  className = '',
  id,
}: {
  title?: string;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={`rounded-lg border border-line bg-surface p-5 sm:p-6 ${className}`}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {title && <h2 className="text-xl">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** Pill badges. Tones map to the approved status vocabulary (lib/regulatory/status.ts). */
const TONES = {
  neutral: 'border-line bg-ivory text-ink',
  accent: 'border-lavender bg-lavender-100 text-plum-800',
  info: 'border-sage bg-sage-100 text-sage-800',
  warning: 'border-amber-700/30 bg-amber-50 text-amber-900',
  alert: 'border-red-700/30 bg-red-50 text-red-900',
} as const;

export type BadgeTone = keyof typeof TONES;

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONES[tone]}`}>
      {children}
    </span>
  );
}

/**
 * Page header: optional breadcrumbs, serif title, subtitle, and the primary action at top right
 * (the reference layout). Exactly one per page; it renders the page's only <h1>.
 */
export function PageTitle({
  children,
  description,
  actions,
  breadcrumbs,
  leading,
  meta,
}: {
  children: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  breadcrumbs?: Crumb[];
  /** A small image or thumbnail before the title (references R4.3, R6). */
  leading?: ReactNode;
  /** A status pill shown beside the title. */
  meta?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      {breadcrumbs && breadcrumbs.length > 0 && <Breadcrumbs items={breadcrumbs} />}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          {leading}
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="text-3xl leading-tight sm:text-4xl">{children}</h1>
              {meta}
            </div>
            {description && <p className="max-w-2xl text-sm text-muted">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export function ReadOnlyNotice() {
  return (
    <p role="note" className="rounded-md border border-line bg-ivory px-3 py-2 text-sm text-muted">
      You have view-only access to this organisation.
    </p>
  );
}
