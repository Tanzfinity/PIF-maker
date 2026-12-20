import type { Metadata } from 'next';
import { LegalPlaceholder } from '@/components/marketing/legal-placeholder';

export const metadata: Metadata = { title: 'Terms of service', robots: { index: false, follow: false } };

export default function TermsPage() {
  return <LegalPlaceholder title="Terms of service" />;
}
