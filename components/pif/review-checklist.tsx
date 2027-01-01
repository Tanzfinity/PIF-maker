import Link from 'next/link';
import { AlertIcon, CheckCircleIcon, CircleIcon } from '@/components/ui/icons';
import type { Translate } from '@/lib/i18n/translate';
import { STEPS } from '@/lib/pif/steps';
import { SECTION_STEP, type RuleResult } from '@/lib/regulatory/completeness/v1';
import { message } from './messages';

/** What each rule of the completeness check looks for, by rule code. */
const ITEM: Record<string, string> = {
  /* i18n */
  'PRODUCT.NAME': 'Product name',
  'PRODUCT.CATEGORY': 'Product category',
  'PRODUCT.INTENDED_PURPOSE': 'Intended purpose and use',
  'PRODUCT.DESCRIPTION': 'Product description',
  'BUSINESS.MANUFACTURER': 'Manufacturer',
  'BUSINESS.NOTIFICATION': 'Notification reference',
  'BUSINESS.RESPONSIBLE_PERSON': 'Responsible Person',
  'FORMULATION.INGREDIENTS': 'Formulation with ingredients',
  'FORMULATION.CONCENTRATIONS': 'Ingredient concentrations',
  'MANUFACTURING.METHOD': 'Method of manufacture',
  'MANUFACTURING.GMP_STATEMENT': 'Statement on Good Manufacturing Practice',
  'MANUFACTURING.GMP_EVIDENCE': 'GMP evidence',
  'SAFETY.CPSR': 'Professional CPSR, declared signed',
  'SAFETY.STABILITY': 'Stability data',
  'SAFETY.MICRO': 'Microbiological data',
  'SAFETY.PACKAGING': 'Packaging compatibility',
  'CLAIMS.EVIDENCE': 'Claims evidence',
  'CLAIMS.ANIMAL_TESTING': 'Animal testing information',
};
/** A rule without a label of its own yet: its code in plain words. */
const itemLabel = (t: Translate, code: string) => {
  const words = (code.split('.')[1] ?? code).replaceAll('_', ' ').toLowerCase();
  return ITEM[code] ? t(ITEM[code]) : words.charAt(0).toUpperCase() + words.slice(1);
};

const MISSING = {
  /* i18n */
  blocking: 'Required',
  warning: 'Recommended',
  info: 'Optional',
};

/** Missing items of one kind, each with the step where it is entered. */
function MissingList({
  t,
  recordId,
  items,
  title,
  required = false,
}: {
  t: Translate;
  recordId: string;
  items: RuleResult[];
  title: string;
  required?: boolean;
}) {
  if (!items.length) return null;
  return (
    <section className="flex flex-col gap-2" data-testid={required ? 'missing-required' : 'missing-recommended'}>
      <h3 className="text-base font-semibold">{title}</h3>
      <ul className="divide-y divide-line border-y border-line">
        {items.map((r) => {
          const step = STEPS[(SECTION_STEP[r.section] ?? 1) - 1];
          return (
            <li key={r.code} className="flex flex-wrap items-center gap-x-6 gap-y-1 py-3">
              {required ? (
                <AlertIcon className="h-5 w-5 shrink-0 text-amber-800" />
              ) : (
                <CircleIcon className="h-5 w-5 shrink-0 text-muted" />
              )}
              <div className="min-w-0 flex-1 basis-60">
                <p className="font-semibold">{itemLabel(t, r.code)}</p>
                <p className="text-sm text-muted">{message(t, r.message)}</p>
              </div>
              <Link
                className="text-sm font-medium text-plum-700 underline underline-offset-4"
                href={`/dashboard/pifs/${recordId}/${step.step}`}
              >
                {t('Go to step {step}: {title}', { step: step.step, title: t(step.short) })}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The result of the completeness check: what is missing first, then every item by step. Presence only. */
export function ReviewChecklist({ t, recordId, results }: { t: Translate; recordId: string; results: RuleResult[] }) {
  const missing = (severity: RuleResult['severity']) =>
    results
      .filter((r) => r.outcome === 'fail' && r.severity === severity)
      .sort((a, b) => (SECTION_STEP[a.section] ?? 7) - (SECTION_STEP[b.section] ?? 7));
  const list = { t, recordId };
  return (
    <div className="flex flex-col gap-8">
      <MissingList {...list} items={missing('blocking')} title={t('Missing required items')} required />
      <MissingList {...list} items={missing('warning')} title={t('Recommended items not present')} />
      <section className="flex flex-col gap-3">
        <h3 className="text-base font-semibold">{t('All items')}</h3>
        <div className="grid gap-x-10 gap-y-6 md:grid-cols-2 xl:grid-cols-3">
          {STEPS.map((s) => {
            const section = Object.keys(SECTION_STEP).find((k) => SECTION_STEP[k] === s.step);
            const rows = results.filter((r) => r.section === section);
            if (!rows.length) return null;
            return (
              <div key={s.step} data-testid={`completeness-${section}`}>
                <h4 className="mb-1.5 text-sm font-semibold text-muted">{t(s.title)}</h4>
                <ul className="flex flex-col gap-1.5 text-sm">
                  {rows.map((r) => (
                    <li key={r.code} className="flex items-start gap-2">
                      {r.outcome === 'pass' ? (
                        <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-sage-800" />
                      ) : r.outcome === 'fail' && r.severity === 'blocking' ? (
                        <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" />
                      ) : (
                        <CircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
                      )}
                      <span className="min-w-0 flex-1">{itemLabel(t, r.code)}</span>
                      <span className={r.outcome === 'pass' ? 'text-sage-800' : 'text-muted'}>
                        {r.outcome === 'pass'
                          ? t('Present')
                          : r.outcome === 'not_applicable'
                            ? t('Not applicable')
                            : t(MISSING[r.severity])}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
