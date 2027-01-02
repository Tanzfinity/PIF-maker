import Link from 'next/link';
import { ChevronDownIcon } from '@/components/ui/icons';
import type { Translate } from '@/lib/i18n/translate';
import { STEPS } from '@/lib/pif/steps';
import { stepComplete, type StepProgress } from './step-progress';

type Props = {
  t: Translate;
  recordId: string;
  current: number;
  progress: StepProgress;
  /** The completeness checker's `supplied` result; step 7 (Review) is complete only when it is true. */
  supplied?: boolean;
};

/** One step: its name and how many of its required items are present. The bar colour only repeats the text. */
function StepItem({ t, recordId, current, progress, supplied, step }: Props & { step: (typeof STEPS)[number] }) {
  const p = progress[step.step];
  const complete = stepComplete(step.step, progress, supplied);
  const active = step.step === current;
  const bar = active ? 'border-plum-700' : complete ? 'border-sage' : 'border-line';
  return (
    <Link
      href={`/dashboard/pifs/${recordId}/${step.step}`}
      aria-current={active ? 'step' : undefined}
      className={`flex h-full items-baseline justify-between gap-3 border-l-4 py-2 pr-2 pl-3 text-sm wrap-anywhere transition-colors hover:text-plum-700 md:flex-col md:justify-start md:gap-0.5 md:border-t-4 md:border-l-0 md:px-0 md:pt-2.5 md:pb-0 ${bar} ${
        active ? 'font-semibold text-plum-900' : 'text-muted'
      }`}
    >
      <span>
        {step.step}. {t(step.short)}
      </span>
      {p && (
        <span className="text-[0.8125rem] font-normal">
          {t('{done} of {required}', { done: p.done, required: p.required })}
        </span>
      )}
      <span className="sr-only">{complete ? t('(complete)') : t('(not complete)')}</span>
    </Link>
  );
}

/**
 * The seven steps and the only progress display of a PIF: a row from the md breakpoint; on phones one
 * line with the current step that opens the full list.
 */
export function WizardNav(props: Props) {
  const { t, current } = props;
  return (
    <nav aria-label={t('PIF steps')}>
      <ol className="card hidden gap-2 md:flex">
        {STEPS.map((s) => (
          <li key={s.step} className="min-w-0 flex-auto xl:flex-1">
            <StepItem {...props} step={s} />
          </li>
        ))}
      </ol>
      <details key={current} className="group rounded-xl border border-line bg-surface shadow-card md:hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-semibold text-plum-900 [&::-webkit-details-marker]:hidden">
          {t('Step {step} of {total}: {title}', {
            step: current,
            total: STEPS.length,
            title: t(STEPS[current - 1].short),
          })}
          <ChevronDownIcon className="h-5 w-5 shrink-0 transition-transform group-open:rotate-180" />
        </summary>
        <ol className="flex flex-col gap-1 border-t border-line p-3">
          {STEPS.map((s) => (
            <li key={s.step}>
              <StepItem {...props} step={s} />
            </li>
          ))}
        </ol>
      </details>
    </nav>
  );
}
