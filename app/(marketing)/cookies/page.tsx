import type { Metadata } from 'next';
import { LegalPlaceholder } from '@/components/marketing/legal-placeholder';

export const metadata: Metadata = { title: 'Cookie policy', robots: { index: false, follow: false } };

export default function CookiesPage() {
  return <LegalPlaceholder title="Cookie policy" />;
}
