import type { ReactNode } from 'react';
import { ButtonLink } from '@/components/ui/button-link';

export type StepLink = { href: string; label: string };
export type StepLinks = { back?: StepLink; next?: StepLink };

/** The end of every step: back, what is saved, and continue. `problem` keeps it in view until it is solved. */
export function StepFooter({
  back,
  next,
  children,
  problem = false,
}: StepLinks & { children?: ReactNode; problem?: boolean }) {
  return (
    <div
      className={`mt-4 flex flex-col gap-4 border-t border-line pt-6 pb-2 sm:flex-row sm:items-center ${
        problem ? 'sticky bottom-0 z-10 bg-surface' : ''
      }`}
    >
      <div className="min-w-0 sm:order-2 sm:flex-1 sm:text-right">{children}</div>
      {back && (
        <ButtonLink variant="secondary" href={back.href} className="order-last sm:order-1">
          {back.label}
        </ButtonLink>
      )}
      {next && (
        <ButtonLink href={next.href} className="sm:order-3">
          {next.label}
        </ButtonLink>
      )}
    </div>
  );
}
