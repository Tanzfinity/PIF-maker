import type { Metadata } from 'next';
import { MarketingPage } from '@/components/marketing/site';
import { TextLink } from '@/components/ui/text-link';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('How it works') };
}

// The seven wizard steps (CLAUDE.md §5; lib/pif/steps.ts).
// prettier-ignore
const STEPS = [ /* i18n */
  { title: 'Product information', text: 'Name, category, intended purpose, product type and description.' },
  { title: 'Business information', text: 'Manufacturer, brand, Responsible Person, address, country and market.' },
  {
    title: 'Formulation',
    text: 'Ingredient names, INCI names, concentrations, functions, formula version and suppliers.',
  },
  { title: 'Manufacturing', text: 'Method, location, GMP information and supporting evidence.' },
  {
    title: 'Safety documentation',
    text: 'Your professional CPSR and other evidence, such as stability, microbiological and packaging compatibility reports.',
  },
  {
    title: 'Claims and declarations',
    text: 'Your product claims and their evidence, animal testing information and declarations.',
  },
  {
    title: 'Review and generate',
    text: 'See what is still missing and review a draft preview. Generating the final PDF is planned here but is not yet switched on.',
  },
];

export default async function HowItWorksPage() {
  const t = await getT();
  return (
    <MarketingPage
      title={t('Seven steps from product to PIF')}
      lead={t(
        'Start a PIF for a product and one market. Save at any point and come back later; your work is kept as a draft.',
      )}
    >
      <ol>
        {STEPS.map((s, i) => (
          <li
            key={s.title}
            className="grid grid-cols-[2.5rem_1fr] gap-x-4 gap-y-1 border-b border-line py-6 lg:grid-cols-[4rem_minmax(14rem,3fr)_8fr] lg:items-center"
          >
            <span
              className="flex h-9 w-9 items-center justify-center rounded-full bg-lavender-100 font-semibold text-plum-800"
              aria-hidden="true"
            >
              {i + 1}
            </span>
            <h2 className="text-xl">{t(s.title)}</h2>
            <p className="max-w-[70ch] text-base text-muted max-lg:col-start-2">{t(s.text)}</p>
          </li>
        ))}
      </ol>
      <div className="mt-10 mb-4 grid gap-x-16 gap-y-4 rounded-xl border border-lavender bg-plum-50 p-6 sm:p-10 lg:grid-cols-[4fr_8fr]">
        <h2 className="text-xl sm:text-2xl">{t('Your professional CPSR stays yours')}</h2>
        <div className="flex max-w-[70ch] flex-col items-start gap-3">
          <p>
            {t(
              'The Cosmetic Product Safety Report must be completed and signed by a suitably qualified safety assessor. PIF Studio never writes a CPSR or a safety assessment. It is built to store and export the report you received exactly as you supply it.',
            )}
          </p>
          <p>{t('Document upload is not open to customers yet.')}</p>
          <TextLink href="/register">{t('Register to start your first PIF')}</TextLink>
        </div>
      </div>
    </MarketingPage>
  );
}
