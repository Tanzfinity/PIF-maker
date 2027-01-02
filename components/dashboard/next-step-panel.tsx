import type { ReactNode } from 'react';
import { ButtonLink } from '@/components/ui/button-link';
import { ArrowRightIcon, ClockIcon } from '@/components/ui/icons';
import { ItemTicks, ProgressRing } from '@/components/ui/progress';
import { getT } from '@/lib/i18n/server';
import { MARKET_LABEL, type DashboardPif, type NextStep } from '@/lib/pif/next-step';
import { NEXT_ITEM_TEXT, OTHER_ITEM_TEXT } from './next-step-text';

/** The one strong element of the dashboard: a single next step, in every state of the account. */
export async function NextStepPanel({ step, canEdit }: { step: NextStep; canEdit: boolean }) {
  const t = await getT();
  const viewOnly = t('You have view-only access. An editor can do this.');
  switch (step.kind) {
    case 'add-product':
      return (
        <Panel
          title={t('Add a product')}
          body={canEdit ? t('Start with the product. Then you can create a PIF for each market.') : viewOnly}
          action={canEdit && <PanelLink href="/dashboard/products?add=1">{t('Add a product')}</PanelLink>}
        />
      );
    case 'create-pif':
      return (
        <Panel
          title={t('Create your first PIF')}
          body={canEdit ? t('A PIF is prepared for one product and one market.') : viewOnly}
          action={canEdit && <PanelLink href="/dashboard/pifs/new">{t('Create PIF')}</PanelLink>}
        />
      );
    case 'item': {
      const text = NEXT_ITEM_TEXT[step.item.code] ?? OTHER_ITEM_TEXT;
      return (
        <Panel
          pif={step.pif}
          title={t(text.title)}
          body={canEdit ? t(text.body) : viewOnly}
          action={
            <PanelLink href={`/dashboard/pifs/${step.pif.id}/${step.item.step}`}>
              {canEdit ? t('Continue') : t('Open PIF')}
            </PanelLink>
          }
        />
      );
    }
    case 'unchecked':
      return (
        <Panel
          pif={step.pif}
          title={t('This PIF could not be checked')}
          body={t('We could not load all of its information. This does not mean that anything is missing.')}
          action={<PanelLink href="/dashboard">{t('Try again')}</PanelLink>}
        />
      );
    case 'cpsr-only':
      return (
        <Panel
          pif={step.pif}
          title={t('Only the professional CPSR is missing')}
          body={t('A qualified safety assessor must complete and sign it.')}
          action={<PanelLink href={`/dashboard/pifs/${step.pif.id}/5`}>{t('Open PIF')}</PanelLink>}
        />
      );
    case 'supplied':
      return (
        <Panel
          title={t('All required documentation supplied')}
          body={t(
            'This means only that the required items are present. PIF Studio does not check their content and does not decide whether a product is safe or meets the law.',
          )}
          action={<PanelLink href="/dashboard/pifs">{t('View all PIFs')}</PanelLink>}
        />
      );
  }
}

const PanelLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <ButtonLink href={href} variant="secondary" className="border-white! px-4.5">
    {children}
    <ArrowRightIcon className="h-4.5 w-4.5" />
  </ButtonLink>
);

async function Panel({
  pif,
  title,
  body,
  action,
}: {
  pif?: DashboardPif;
  title: string;
  body: string;
  action: ReactNode;
}) {
  const t = await getT();
  const check = pif?.check;
  const cpsrMissing = pif?.cpsrStatus === 'missing';
  return (
    <section
      aria-labelledby="next-step-title"
      data-testid="next-step"
      className="on-dark night-glow grid items-center gap-7 rounded-xl p-5 text-white shadow-card sm:p-7 xl:grid-cols-[minmax(0,1fr)_minmax(0,31rem)] xl:gap-8"
    >
      <div className={`flex flex-col items-start gap-2.5 ${check ? '' : 'xl:col-span-2'}`}>
        <p className="flex items-center gap-2 font-medium">
          <ClockIcon className="h-5 w-5 shrink-0 text-honey" />
          {t('Next step')}
        </p>
        {pif && (
          <p className="mt-1 rounded-[0.875rem] border border-white/20 bg-white/10 px-3 py-0.5 text-[0.8125rem] wrap-anywhere">
            {pif.productName} <span aria-hidden="true">•</span> {t(MARKET_LABEL[pif.market])}
          </p>
        )}
        <h2 id="next-step-title" className="text-[1.5rem] leading-tight text-white sm:text-[1.75rem]">
          {title}
        </h2>
        <p className="max-w-[60ch] text-night-text">{body}</p>
        {action && <div className="mt-3">{action}</div>}
      </div>
      {check && (
        <div className="flex flex-col gap-5 max-xl:border-t max-xl:border-white/15 max-xl:pt-6 sm:flex-row sm:items-center sm:gap-6 xl:border-l xl:border-white/15 xl:py-6 xl:pl-8">
          <ProgressRing
            value={check.present}
            max={check.items.length}
            tone="dark"
            label={
              <span className="text-xl font-semibold tabular-nums">
                {check.present}/{check.items.length}
              </span>
            }
          />
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <p className="font-medium">
              {t.n(
                check.items.length,
                '{present} of {count} required item present',
                '{present} of {count} required items present',
                { present: check.present },
              )}
            </p>
            <ItemTicks items={check.items.map((i) => i.present)} />
            {cpsrMissing && (
              <p className="text-sm text-night-text">{t('The professional CPSR comes from your safety assessor.')}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
