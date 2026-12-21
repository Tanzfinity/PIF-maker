import Link from 'next/link';
import { STEPS } from '@/lib/pif/steps';
import { CheckCircleIcon, CircleIcon } from '@/components/ui/icons';
import { stepComplete, type StepProgress } from './step-progress';

/**
 * The seven wizard steps (references R6, R2.4). From the lg breakpoint a vertical list with a tick
 * or an empty circle; below it a horizontal strip that scrolls sideways. The icons are decorative:
 * the visible "done/required" count and the screen-reader text carry the same information.
 */
export function WizardNav({
  recordId,
  current,
  progress,
  supplied = false,
}: {
  recordId: string;
  current: number;
  progress: StepProgress;
  /** The completeness checker's `supplied` result; step 7 (Review) is ticked only when it is true. */
  supplied?: boolean;
}) {
  return (
    <nav aria-label="PIF steps" className="relative -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0 lg:overflow-visible">
      <ol className="flex min-w-max gap-2 text-sm lg:min-w-0 lg:flex-col lg:gap-0.5">
        {STEPS.map((s) => {
          const p = progress[s.step];
          const complete = stepComplete(s.step, progress, supplied);
          const active = s.step === current;
          return (
            <li key={s.step}>
              <Link
                href={`/dashboard/pifs/${recordId}/${s.step}`}
                aria-current={active ? 'step' : undefined}
                className={`flex items-center gap-2.5 rounded-md border px-3 py-2 transition-colors lg:border-transparent ${
                  active
                    ? 'border-plum-700 bg-plum-50 font-medium text-plum-900'
                    : 'border-line bg-surface text-ink hover:bg-plum-50 lg:bg-transparent'
                }`}
              >
                <span className="min-w-0 flex-1 whitespace-nowrap lg:whitespace-normal">
                  {s.step}. {s.title}
                </span>
                {p && (
                  <span className={`text-xs ${complete ? 'text-sage-800' : 'text-muted'}`}>
                    {p.done}/{p.required}
                  </span>
                )}
                {complete ? (
                  <CheckCircleIcon className="h-4 w-4 shrink-0" />
                ) : (
                  <CircleIcon className="h-4 w-4 shrink-0" />
                )}
                <span className="sr-only">{complete ? '(complete)' : '(not complete)'}</span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
