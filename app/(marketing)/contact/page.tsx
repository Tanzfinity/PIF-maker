import type { Metadata } from 'next';
import { MarketingPage, ReviewNote, Section } from '@/components/marketing/site';
import { TextLink } from '@/components/ui/text-link';
import { getT } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('Contact') };
}

/** Placeholder: no contact address or form back end exists yet; nothing is collected here. */
export default async function ContactPage() {
  const t = await getT();
  return (
    <MarketingPage
      title={t('Contact')}
      lead={t('You cannot write to us from this website yet.')}
      note={
        <ReviewNote>
          {t(
            'Contact details are to be confirmed. There is no contact form on this preview site, and no message sent from here would be received.',
          )}
        </ReviewNote>
      }
    >
      <Section title={t('Your question may be answered here')}>
        <ul className="flex flex-col gap-3">
          <li>
            <TextLink href="/faq">{t('Frequently asked questions')}</TextLink>
          </li>
          <li>
            <TextLink href="/how-it-works">{t('How it works')}</TextLink>
          </li>
          <li>
            <TextLink href="/pricing">{t('Pricing')}</TextLink>
          </li>
        </ul>
      </Section>
    </MarketingPage>
  );
}
