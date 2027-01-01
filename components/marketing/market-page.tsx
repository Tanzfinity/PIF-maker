import { TextLink } from '@/components/ui/text-link';
import { getT } from '@/lib/i18n/server';
import { RowList } from './row-list';
import { MarketingPage, ReviewNote, Section } from './site';

/**
 * Shared body of the UK and EU information pages. Every statement repeats what the project already
 * documents (CLAUDE.md §6, docs/compliance/market-specific-data.md); nothing here is legal advice,
 * and the page says that the content awaits professional review.
 */
export async function MarketPage({
  title,
  lead,
  law,
  notification,
}: {
  title: string;
  lead: string;
  law: string[];
  notification: string[];
}) {
  const t = await getT();
  return (
    <MarketingPage
      title={title}
      lead={lead}
      note={
        <ReviewNote>
          {t(
            'This page is general information prepared for the preview. It awaits review by a qualified regulatory professional and is not legal advice. PIF Studio does not make any product compliant and does not decide whether a product is safe or meets the law.',
          )}
        </ReviewNote>
      }
    >
      <Section title={t('The legal basis')}>
        <Paragraphs items={law} />
      </Section>
      <Section
        title={t('What a PIF contains')}
        lead={t('PIF Studio helps you organise the parts a Product Information File brings together.')}
      >
        <RowList
          items={[
            t('A description of the cosmetic product'),
            t('The Cosmetic Product Safety Report (CPSR), Part A (safety information) and Part B (safety assessment)'),
            t('The method of manufacture and a statement of compliance with good manufacturing practice (GMP)'),
            t('Proof of the effects claimed for the product'),
            t('Information on any animal testing'),
          ]}
        />
      </Section>
      <Section title={t('The CPSR')}>
        <Paragraphs
          items={[
            t(
              'The safety assessment must be completed and signed by a suitably qualified safety assessor. PIF Studio never writes or alters a CPSR. It is built to keep the report you received exactly as you supply it. Document upload is not open to customers yet.',
            ),
          ]}
        />
      </Section>
      <Section title={t('Keeping the PIF')}>
        <Paragraphs
          items={[
            t(
              'The Responsible Person keeps the PIF readily accessible at the Responsible Person’s address. A PIF is kept for ten years after the last batch of the product is placed on the market.',
            ),
          ]}
        />
      </Section>
      <Section title={t('Product notification')}>
        <Paragraphs
          items={[
            ...notification,
            t('PIF Studio records the reference you enter. It does not submit or check notifications.'),
          ]}
        />
        <p className="mt-8">
          <TextLink href="/how-it-works">{t('How PIF Studio organises this, step by step')}</TextLink>
        </p>
      </Section>
    </MarketingPage>
  );
}

function Paragraphs({ items }: { items: string[] }) {
  return (
    <div className="flex max-w-[70ch] flex-col gap-3">
      {items.map((p) => (
        <p key={p}>{p}</p>
      ))}
    </div>
  );
}
