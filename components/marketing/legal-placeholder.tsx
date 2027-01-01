import { TextLink } from '@/components/ui/text-link';
import { getT } from '@/lib/i18n/server';
import { MarketingPage, ReviewNote, Section } from './site';

// prettier-ignore
const PAGES = [ /* i18n */
  { label: 'Terms of service', href: '/terms' },
  { label: 'Privacy notice', href: '/privacy' },
  { label: 'Cookie policy', href: '/cookies' },
  { label: 'Regulatory disclaimer', href: '/regulatory-disclaimer' },
];

/**
 * Legal page placeholder (decision D30: legal texts await a lawyer). No legal text is invented
 * here, and the pages are excluded from search indexing.
 */
export async function LegalPlaceholder({ title, lead, href }: { title: string; lead: string; href: string }) {
  const t = await getT();
  return (
    <MarketingPage
      title={title}
      lead={lead}
      note={
        <ReviewNote>
          {t(
            'Draft — not published, awaiting legal review. The text of this page has not been written yet and will be provided after legal review. Nothing on this page forms part of any agreement.',
          )}
        </ReviewNote>
      }
    >
      <Section title={t('Other legal pages')} lead={t('These are also waiting for legal review.')}>
        <ul className="flex flex-col gap-3">
          {PAGES.filter((p) => p.href !== href).map((p) => (
            <li key={p.href}>
              <TextLink href={p.href}>{t(p.label)}</TextLink>
            </li>
          ))}
        </ul>
      </Section>
    </MarketingPage>
  );
}
