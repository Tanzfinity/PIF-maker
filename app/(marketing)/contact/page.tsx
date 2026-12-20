import type { Metadata } from 'next';
import { PageIntro, ReviewNote } from '@/components/marketing/site';

export const metadata: Metadata = { title: 'Contact' };

/** Placeholder: no contact address or form back end exists yet; nothing is collected here. */
export default function ContactPage() {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-16">
      <PageIntro eyebrow="Contact" title="Contact" />
      <ReviewNote>
        Contact details are to be confirmed. There is no contact form on this preview site, and no message sent from
        here would be received.
      </ReviewNote>
    </div>
  );
}
