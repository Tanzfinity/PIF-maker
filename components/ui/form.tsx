/**
 * Small UI primitives in the PIF Studio modern style (docs/design/visual-identity.md).
 * Server-safe: no hooks. Colours come only from the tokens in app/globals.css.
 */
import type { ComponentProps, ReactNode } from 'react';
import { Breadcrumbs, type Crumb } from './breadcrumbs';

export const controlClass =
  'rounded-lg border border-line-strong bg-surface px-3 py-2.5 text-[0.9375rem] font-normal text-ink outline-none transition-colors placeholder:text-muted focus:border-plum-600 focus:ring-2 focus:ring-lavender disabled:bg-canvas disabled:text-muted';

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium text-ink">
      {label}
      {children}
      {hint && <span className="text-[0.8125rem] font-normal text-muted">{hint}</span>}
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
  return <select {...props} className={`${controlClass} max-w-full ${props.className ?? ''}`} />;
}

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'violet-shade border border-plum-700 bg-plum-700 text-white shadow-card hover:border-plum-800 hover:bg-plum-800',
  secondary: 'border border-line-mid bg-surface text-plum-900 shadow-card hover:bg-plum-50',
  danger: 'border border-red-700/50 bg-surface text-red-800 hover:bg-red-50',
  ghost: 'border border-transparent text-plum-700 hover:bg-plum-50',
};

/** Shared by <Button> and <ButtonLink> so links that act as buttons look identical. */
export function buttonClass(variant: ButtonVariant = 'primary', extra = '') {
  return `inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-[0.9375rem] font-semibold transition-colors disabled:opacity-60 ${BUTTON_VARIANTS[variant]} ${extra}`;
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
    <section id={id} className={`card ${className}`}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {title && <h2 className="text-lg">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** Status tags. Tones map to the approved status vocabulary (lib/regulatory/status.ts). */
const TONES = {
  neutral: 'bg-line/70 text-ink',
  accent: 'bg-lavender-100 text-plum-800',
  info: 'bg-sage-100 text-sage-800',
  warning: 'bg-amber-100 text-amber-900',
  alert: 'bg-red-100 text-red-900',
} as const;

export type BadgeTone = keyof typeof TONES;

export function Badge({
  tone = 'neutral',
  icon,
  children,
}: {
  tone?: BadgeTone;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[0.875rem] px-2.5 py-0.5 text-[0.8125rem] font-medium ${TONES[tone]}`}
    >
      {icon}
      {children}
    </span>
  );
}

/**
 * The white bar at the top of every dashboard page: breadcrumbs, title, and the page's actions at the
 * right. It reaches the edges of <main> (the negative margins match its padding in shell.tsx), so it is
 * always the first thing on a page. Exactly one per page; it renders the page's only <h1>.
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
    <div className="relative isolate -mx-4 flex flex-col gap-1 self-stretch px-4 py-4 before:absolute before:inset-y-0 before:left-0 before:-z-10 before:w-screen before:border-b before:border-line before:bg-surface sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
      <Breadcrumbs items={breadcrumbs} />
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 items-center gap-4">
          {leading}
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="text-[1.5rem] leading-tight">{children}</h1>
              {meta}
            </div>
            {description && <p className="max-w-[70ch] text-muted">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export { ReadOnlyNotice } from './read-only-notice';
