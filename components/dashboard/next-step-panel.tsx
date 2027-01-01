import type { ReactNode } from 'react';
import { ButtonLink } from '@/components/ui/button-link';
import { ItemTicks } from '@/components/ui/progress';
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
  <ButtonLink href={href} variant="secondary" className="focus-visible:outline-white">
    {children}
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
      className="grid items-center gap-8 rounded-[1.25rem] bg-plum-700 p-6 text-white sm:p-9 xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)] xl:gap-12"
    >
      <div className={`flex flex-col items-start gap-2 ${check ? '' : 'xl:col-span-2'}`}>
        {pif && (
          <p className="text-lavender-100">
            {t('{product}, {market}', { product: pif.productName, market: t(MARKET_LABEL[pif.market]) })}
          </p>
        )}
        <h2 id="next-step-title" className="text-[1.625rem] leading-tight text-white sm:text-[1.875rem]">
          {title}
        </h2>
        <p className="max-w-[60ch] text-lavender-100">{body}</p>
        {action && <div className="mt-4">{action}</div>}
      </div>
      {check && (
        <div className="flex flex-col gap-3">
          <p className="font-semibold">
            {t.n(
              check.items.length,
              '{present} of {count} required item present',
              '{present} of {count} required items present',
              { present: check.present },
            )}
          </p>
          <ItemTicks items={check.items.map((i) => i.present)} />
          {cpsrMissing && (
            <p className="text-lavender-100">{t('The professional CPSR comes from your safety assessor.')}</p>
          )}
        </div>
      )}
    </section>
  );
}
