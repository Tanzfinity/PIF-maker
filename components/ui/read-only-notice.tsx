'use client';

import { useT } from '@/lib/i18n/client';

export function ReadOnlyNotice() {
  const t = useT();
  return (
    <p role="note" className="rounded-lg bg-lavender-100 px-4 py-3 text-ink">
      {t('You have view-only access to this organisation.')}
    </p>
  );
}
