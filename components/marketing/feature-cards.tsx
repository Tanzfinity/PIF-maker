import type { ReactElement, ReactNode } from 'react';
import { CheckIcon, CheckRingIcon, CircleIcon, DocumentIcon, PenIcon } from '@/components/ui/icons';
import { ROLE_LABEL } from '@/components/dashboard/roles';
import { getT } from '@/lib/i18n/server';
import type { Translate } from '@/lib/i18n/translate';

/** Three cards: what PIF Studio does, what the customer does, and what only a safety assessor does. */
export async function FeatureCards() {
  const t = await getT();
  return (
    <ul className="grid gap-6 lg:grid-cols-3">
      <FeatureCard
        picture={<ChecklistPicture t={t} />}
        who="PIF Studio"
        title={t('Checklists, formulas and labels')}
        items={[
          t('Lists the required items for each product and market'),
          t('Shows which ones are missing and where to add them'),
          t('Keeps product details, ingredients and formula versions together'),
          t('Makes product labels for Great Britain from the same details'),
        ]}
      />
      <FeatureCard
        picture={<TeamPicture t={t} />}
        who={t('You and your business')}
        title={t('Your information and your team')}
        items={[
          t('Enter the information and check that it is right'),
          t('Name a Responsible Person, who stays responsible for the file'),
          t('Ask suppliers and manufacturers for what they hold'),
          t('Decide on claims and their evidence, with professional advice'),
        ]}
      />
      <FeatureCard
        picture={<ReportPicture t={t} />}
        who={t('Your qualified safety assessor')}
        title={t('The safety report')}
        items={[
          t('Assesses the product'),
          t('Completes the Cosmetic Product Safety Report (CPSR), Parts A and B'),
          t('Signs it'),
        ]}
        note={t('This happens outside PIF Studio. PIF Studio never writes or changes a safety report.')}
      />
    </ul>
  );
}

function FeatureCard({
  picture,
  who,
  title,
  items,
  note,
}: {
  picture: ReactNode;
  who: string;
  title: string;
  items: string[];
  note?: string;
}) {
  return (
    <li className="flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <div
        aria-hidden="true"
        className="relative flex h-54 items-end justify-center overflow-hidden border-b border-line bg-canvas px-6 text-sm text-plum-900"
      >
        {picture}
      </div>
      <div className="flex flex-1 flex-col p-6">
        <p className="text-[0.9375rem] text-muted">{who}</p>
        <h3 className="mt-1 text-xl">{title}</h3>
        <ul className="mt-4 flex flex-col gap-2.5 text-[0.9375rem]">
          {items.map((text) => (
            <li key={text} className="flex gap-2.5">
              <CheckIcon className="mt-0.5 h-4.5 w-4.5 shrink-0 text-sage-800" />
              <span className="min-w-0">{text}</span>
            </li>
          ))}
        </ul>
        {note && <p className="mt-4 text-sm text-muted">{note}</p>}
      </div>
    </li>
  );
}

const chip =
  'flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 shadow-card [&>span]:min-w-0 [&>span]:truncate';

const Chip = ({ icon: Icon, children, className = '' }: { icon: IconType; children: string; className?: string }) => (
  <span className={`${chip} ${className}`}>
    <Icon className="h-4.5 w-4.5 shrink-0 text-plum-700" />
    <span>{children}</span>
  </span>
);
type IconType = (p: { className?: string }) => ReactElement;

/** Drawn examples. They use words of the app itself and show no finished or approved file. */
const ChecklistPicture = ({ t }: { t: Translate }) => (
  <div className="relative h-47 w-full max-w-88">
    <div className="absolute inset-y-0 left-0 w-[82%] rounded-t-xl border border-b-0 border-line bg-surface p-4 shadow-card">
      <span className="flex items-center gap-2 text-base font-semibold">
        <DocumentIcon className="h-5.5 w-5.5 shrink-0 text-plum-700" />
        <span className="truncate">{t('Required items')}</span>
      </span>
    </div>
    <span className="absolute top-12 left-7 h-28 w-4 rounded-bl-lg border-b border-l border-line-mid" />
    <Chip icon={CheckRingIcon} className="absolute top-13 right-[14%] left-11">
      {t('Product name')}
    </Chip>
    <Chip icon={CheckRingIcon} className="absolute top-25 right-0 left-11">
      {t('Ingredients with INCI names')}
    </Chip>
    <Chip icon={CircleIcon} className="absolute top-37 right-0 left-11">
      {t('Method of manufacture')}
    </Chip>
  </div>
);

const TeamPicture = ({ t }: { t: Translate }) => (
  <div className="relative h-47 w-full max-w-92">
    <div className="absolute top-0 left-0 flex w-[62%] items-start gap-3 rounded-xl border border-line bg-surface p-4 pb-8 shadow-card">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-plum-700 font-semibold text-white">
        {[...t(ROLE_LABEL.owner)][0]}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-semibold">{t(ROLE_LABEL.owner)}</span>
        <span className="truncate text-muted">{t('Your business')}</span>
      </span>
    </div>
    <span className="absolute top-20 left-[27%] h-12 w-[22%] rounded-bl-lg border-b border-l border-dashed border-line-strong" />
    <span className="absolute bottom-5 left-0 flex -space-x-2">
      {(['admin', 'editor', 'viewer'] as const).map((r, i) => (
        <span
          key={r}
          className={`flex h-10 w-10 items-center justify-center rounded-full font-semibold ring-2 ring-canvas ${['bg-lavender-100 text-plum-800', 'bg-sage-100 text-sage-800', 'bg-amber-100 text-amber-900'][i]}`}
        >
          {[...t(ROLE_LABEL[r])][0]}
        </span>
      ))}
    </span>
    <span className="absolute right-0 bottom-4 flex w-[53%] flex-col gap-2">
      {[t('Ingredients'), t('Manufacturer'), t('Claims')].map((text) => (
        <Chip key={text} icon={DocumentIcon}>
          {text}
        </Chip>
      ))}
    </span>
  </div>
);

const ReportPicture = ({ t }: { t: Translate }) => (
  <div className="relative h-47 w-full max-w-80">
    <div className="absolute inset-y-0 left-[6%] flex w-[56%] flex-col gap-2.5 rounded-t-xl border border-b-0 border-line bg-surface p-5 shadow-card">
      <span className="flex items-center justify-between">
        <span className="text-base font-semibold">CPSR</span>
        <DocumentIcon className="h-5.5 w-5.5 text-muted" />
      </span>
      <span className="mt-1 h-1.5 rounded-full bg-line" />
      <span className="h-1.5 rounded-full bg-line" />
      <span className="h-1.5 rounded-full bg-line" />
      <span className="h-1.5 w-2/3 rounded-full bg-line" />
      <svg viewBox="0 0 90 34" className="mt-1 h-9 w-24 self-start" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path
          strokeLinecap="round"
          d="M6 26C14 10 22 2 24 7c2 6-12 23-9 22 5-1 10-14 14-13 3 1-3 10 1 9 4 0 5-8 9-8 3 1-1 8 3 7 5-1 7-6 12-5 4 0 4 4 9 3l17-3"
        />
      </svg>
    </div>
    <span className="absolute top-9 right-[6%] flex h-18 w-18 items-center justify-center rounded-full border-2 border-plum-100 bg-surface text-plum-700 shadow-card">
      <PenIcon className="h-8 w-8" />
    </span>
    <span className="absolute right-0 bottom-5 max-w-[68%] rounded-lg border border-lavender bg-plum-50 px-3.5 py-2.5 font-medium shadow-card">
      {t('Your safety assessor')}
    </span>
  </div>
);
