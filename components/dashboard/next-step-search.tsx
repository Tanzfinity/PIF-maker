import Form from 'next/form';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Button, controlClass } from '@/components/ui/form';
import { getT } from '@/lib/i18n/server';

/** Search above a list. It only changes the page's address, so the result can be bookmarked. */
export async function ListSearch({
  action,
  label,
  q,
  active,
  children,
}: {
  action: string;
  label: string;
  q: string;
  /** Something is being filtered, so offer to clear it. */
  active: boolean;
  children?: ReactNode;
}) {
  const t = await getT();
  return (
    <Form action={action} role="search" className="flex flex-wrap items-end gap-3">
      <label className="flex min-w-0 flex-1 basis-60 flex-col gap-1.5 text-sm font-medium sm:max-w-sm">
        {label}
        <input key={q} type="search" name="q" defaultValue={q} maxLength={100} className={controlClass} />
      </label>
      {children}
      <Button variant="secondary">{t('Search')}</Button>
      {active && (
        <Link href={action} className="px-1 py-2.5 font-medium text-plum-700 underline underline-offset-4">
          {t('Clear')}
        </Link>
      )}
    </Form>
  );
}
