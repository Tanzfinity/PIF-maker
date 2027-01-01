import { TabLinks } from '@/components/ui/tabs';
import { getT } from '@/lib/i18n/server';

/** The two settings pages: the organisation's and the signed-in person's own. */
export async function SettingsTabs({ current }: { current: 'organisation' | 'account' }) {
  const t = await getT();
  return (
    <TabLinks
      label={t('Settings sections')}
      items={[
        { label: t('Organisation settings'), href: '/dashboard/settings', current: current === 'organisation' },
        { label: t('Your account'), href: '/dashboard/settings/account', current: current === 'account' },
      ]}
    />
  );
}
