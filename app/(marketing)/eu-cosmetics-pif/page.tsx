import type { Metadata } from 'next';
import { MarketPage } from '@/components/marketing/market-page';

export const metadata: Metadata = { title: 'EU cosmetics PIF' };

export default function EuPage() {
  return (
    <MarketPage
      eyebrow="European Union"
      title="Product Information Files in the EU"
      lead="PIF Studio keeps a separate regulatory profile for the European Union."
      law="In the European Union, cosmetic products are governed by Regulation (EC) No 1223/2009. PIF Studio’s EU profile is a draft until reviewed by a qualified professional."
      notification="For the European Union, the notification reference is a CPNP reference (Cosmetic Products Notification Portal). PIF Studio records the reference you enter; it does not submit or check notifications."
    />
  );
}
