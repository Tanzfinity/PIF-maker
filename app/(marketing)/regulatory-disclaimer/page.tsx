import type { Metadata } from 'next';
import { LegalPlaceholder } from '@/components/marketing/legal-placeholder';

export const metadata: Metadata = { title: 'Regulatory disclaimer', robots: { index: false, follow: false } };

export default function RegulatoryDisclaimerPage() {
  return <LegalPlaceholder title="Regulatory disclaimer" />;
}
