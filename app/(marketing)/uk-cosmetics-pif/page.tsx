import type { Metadata } from 'next';
import { MarketPage } from '@/components/marketing/market-page';

export const metadata: Metadata = { title: 'UK cosmetics PIF' };

export default function UkPage() {
  return (
    <MarketPage
      eyebrow="Great Britain and Northern Ireland"
      title="Product Information Files in the UK"
      lead="PIF Studio keeps separate regulatory profiles for Great Britain and Northern Ireland: their requirements are not assumed to be identical."
      law="In Great Britain, cosmetic products are governed by the UK Cosmetics Regulation. In Northern Ireland, Regulation (EC) No 1223/2009 applies under the Windsor Framework. PIF Studio’s market profiles are drafts until reviewed by a qualified professional."
      notification="Notification references are kept separate by market: an SCPN reference (Submit Cosmetic Product Notification) for Great Britain, and a CPNP reference (Cosmetic Products Notification Portal) for Northern Ireland. PIF Studio records the reference you enter; it does not submit or check notifications."
    />
  );
}
