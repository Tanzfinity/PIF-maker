import type { ReactNode } from 'react';
import { PrototypeImage, prototypeImageryEnabled } from '@/components/ui/prototype-image';

/**
 * Dashboard welcome banner (references R5.1, R1.1): serif greeting and organisation subtitle on
 * the left; the prototype photograph on the right only when the prototype flag is on. Below the
 * sm breakpoint the photograph stacks under the text. Renders the page's only <h1>.
 */
export function WelcomeBanner({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  const photo = prototypeImageryEnabled();
  return (
    <section className="overflow-hidden rounded-xl border border-line bg-plum-50">
      <div className={`grid ${photo ? 'sm:grid-cols-[1fr_minmax(0,22rem)]' : ''}`}>
        <div className="flex flex-col justify-center gap-2 px-6 py-7 sm:px-8 sm:py-9">
          <h1 className="text-3xl leading-tight sm:text-4xl">{title}</h1>
          {subtitle && <p className="text-base text-muted">{subtitle}</p>}
          {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
        </div>
        {photo && (
          <PrototypeImage
            name="banner"
            className="h-44 sm:h-auto sm:min-h-44"
            sizes="(min-width: 640px) 22rem, 100vw"
          />
        )}
      </div>
    </section>
  );
}
