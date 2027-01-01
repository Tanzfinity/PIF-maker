import type { ReactNode } from 'react';

/**
 * An open page section: a heading with an optional explanation, then the content. With `split`, wide
 * screens show the explanation in its own column beside the content (forms and settings).
 */
export function Section({
  title,
  description,
  actions,
  split = false,
  id,
  className = '',
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  split?: boolean;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={`grid min-w-0 scroll-mt-6 content-start gap-5 ${
        split
          ? 'border-t border-line pt-8 xl:grid-cols-[19rem_minmax(0,1fr)] xl:gap-14 2xl:grid-cols-[24rem_minmax(0,1fr)]'
          : ''
      } ${className}`}
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="text-xl">{title}</h2>
          {actions}
        </div>
        {description && <p className="max-w-[70ch] text-muted">{description}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
