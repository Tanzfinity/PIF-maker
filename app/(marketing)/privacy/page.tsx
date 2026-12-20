import type { Metadata } from 'next';
import { LegalPlaceholder } from '@/components/marketing/legal-placeholder';

export const metadata: Metadata = { title: 'Privacy notice', robots: { index: false, follow: false } };

export default function PrivacyPage() {
  return <LegalPlaceholder title="Privacy notice" />;
}
