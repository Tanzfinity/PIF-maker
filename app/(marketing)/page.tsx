import type { ReactNode } from 'react';
import { Checklist } from '@/components/marketing/checklist';
import { PlanTable, PriceNote } from '@/components/marketing/prices';
import { QuestionList, questionGroups } from '@/components/marketing/questions';
import { RowList } from '@/components/marketing/row-list';
import { frameClass, Section } from '@/components/marketing/site';
import { ButtonLink } from '@/components/ui/button-link';
import { TextLink } from '@/components/ui/text-link';
import { getT } from '@/lib/i18n/server';

export default async function Home() {
  const t = await getT();
  const [documentation, documents] = questionGroups(t);
  const markets = [
    { name: t('Great Britain'), law: t('UK Cosmetics Regulation'), system: 'SCPN' },
    {
      name: t('Northern Ireland'),
      law: t('Regulation (EC) No 1223/2009, which applies under the Windsor Framework'),
      system: 'CPNP',
    },
    { name: t('European Union'), law: t('Regulation (EC) No 1223/2009'), system: 'CPNP' },
  ];
  const th = 'border-b border-line-strong py-2.5 pr-4 text-sm font-medium text-muted';
  // Rows become stacked blocks on small screens.
  const td = 'py-0.5 pr-4 align-top sm:table-cell sm:border-b sm:border-line sm:py-3.5 max-sm:block';

  return (
    <div className={`${frameClass} pb-12`}>
      <div className="grid items-start gap-x-16 gap-y-10 py-10 sm:py-14 *:min-w-0 lg:grid-cols-[5fr_7fr] lg:py-16">
        <div className="flex flex-col items-start gap-6 lg:sticky lg:top-10">
          <h1 className="text-[2.25rem] leading-[1.08] text-pretty sm:text-5xl 2xl:text-6xl 2xl:leading-[1.06]">
            {t('How much of your Product Information File do you already have?')}
          </h1>
          <p className="max-w-[46ch] text-lg text-muted">
            {t(
              'UK and EU cosmetics rules ask for a Product Information File (PIF) for each cosmetic product. Tick what you already have. You will see what is missing and who it comes from.',
            )}
          </p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <ButtonLink href="/register">{t('Create a free account')}</ButtonLink>
            <TextLink href="/how-it-works">{t('See how it works')}</TextLink>
          </div>
        </div>
        <Checklist />
      </div>

      <section id="who" aria-labelledby="who-title" className="border-t border-line py-12 lg:py-16">
        <h2 id="who-title" className="text-2xl leading-tight sm:text-[1.75rem]">
          {t('What PIF Studio does, and what stays with people')}
        </h2>
        <div className="mt-8 grid gap-x-12 gap-y-10 lg:grid-cols-3">
          <Role title="PIF Studio">
            <RowList
              items={[
                t('Lists the required items for each product and market'),
                t('Shows which ones are missing and where to add them'),
                t('Keeps product details, ingredients and formula versions together'),
                t('Never writes or changes a safety report'),
              ]}
            />
          </Role>
          <Role title={t('You and your business')}>
            <RowList
              items={[
                t('Enter the information and check that it is right'),
                t('Name a Responsible Person, who stays responsible for the file'),
                t('Ask suppliers and manufacturers for what they hold'),
                t('Decide on claims and their evidence, with professional advice'),
              ]}
            />
          </Role>
          <Role title={t('Your qualified safety assessor')} quiet>
            <RowList
              className="divide-lavender!"
              items={[
                t('Assesses the product'),
                t('Completes the Cosmetic Product Safety Report (CPSR), Parts A and B'),
                t('Signs it'),
              ]}
            />
          </Role>
        </div>
      </section>

      <Section
        id="markets"
        title={t('One product, a separate file for each market')}
        lead={t('Each market has its own list, so you can see what is missing for each one.')}
      >
        <table className="w-full border-collapse text-left">
          <thead className="max-sm:sr-only">
            <tr>
              <th scope="col" className={th}>
                {t('Market')}
              </th>
              <th scope="col" className={th}>
                {t('Rules')}
              </th>
              <th scope="col" className={th}>
                {t('Product notification')}
              </th>
            </tr>
          </thead>
          <tbody>
            {markets.map((m) => (
              <tr key={m.name} className="max-sm:block max-sm:border-b max-sm:border-line max-sm:py-3">
                <th scope="row" className={`${td} font-semibold text-plum-900`}>
                  {m.name}
                </th>
                <td className={td}>{m.law}</td>
                <td className={td}>{m.system}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-4 max-w-[70ch] text-sm text-muted">
          {t(
            'These market profiles are drafts awaiting professional review. PIF Studio does not submit notifications for you.',
          )}
        </p>
        <p className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
          <TextLink href="/uk-cosmetics-pif">{t('Product Information Files in the UK')}</TextLink>
          <TextLink href="/eu-cosmetics-pif">{t('Product Information Files in the EU')}</TextLink>
        </p>
      </Section>

      <Section
        id="pricing"
        title={t('Preparing a PIF is free')}
        lead={
          <div className="flex flex-col items-start gap-4">
            <p>
              {t(
                'Only generating the final PDF of a new major version uses one credit. Every plan has the same features.',
              )}
            </p>
            <TextLink href="/pricing">{t('See credit packs and what is free')}</TextLink>
          </div>
        }
      >
        <PlanTable />
        <div className="mt-4">
          <PriceNote />
        </div>
      </Section>

      <Section
        id="questions"
        title={t('Questions people ask first')}
        lead={<TextLink href="/faq">{t('All questions and answers')}</TextLink>}
      >
        <QuestionList items={[...documentation.items, documents.items[0]]} />
      </Section>
    </div>
  );
}

function Role({ title, quiet = false, children }: { title: string; quiet?: boolean; children: ReactNode }) {
  return (
    <div className={`flex flex-col gap-4 lg:py-7 ${quiet ? 'rounded-2xl bg-lavender-100 p-6 lg:px-8' : ''}`}>
      <h3 className={`border-b pb-4 text-lg ${quiet ? 'border-lavender' : 'border-line-strong'}`}>{title}</h3>
      {children}
    </div>
  );
}
