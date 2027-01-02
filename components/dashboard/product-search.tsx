'use client';

import Form from 'next/form';
import { useEffect, useRef } from 'react';
import { SearchIcon } from '@/components/ui/icons';
import { useT } from '@/lib/i18n/client';

/** Search in the sidebar: it opens the Products page with the result. Ctrl+K or Cmd+K moves there. */
export function ProductSearch() {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      // On a small screen the closed sidebar is hidden and cannot take the focus.
      if (!input.current || getComputedStyle(input.current).visibility === 'hidden') return;
      if (document.querySelector('dialog[open], :popover-open')) return;
      e.preventDefault();
      input.current.focus();
      input.current.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <Form action="/dashboard/products" role="search" className="relative">
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 h-4.5 w-4.5 -translate-y-1/2 text-night-muted" />
      <input
        ref={input}
        type="text"
        enterKeyHint="search"
        name="q"
        maxLength={100}
        aria-label={t('Search products')}
        aria-keyshortcuts="Control+K Meta+K"
        placeholder={t('Search products')}
        className="peer w-full rounded-lg border border-night-line bg-night-raised py-2 pr-2.5 pl-9 text-sm text-white placeholder:text-night-muted lg:pr-16"
      />
      <kbd
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 hidden -translate-y-1/2 font-sans text-xs text-night-muted peer-focus:hidden lg:block"
      >
        Ctrl K
      </kbd>
    </Form>
  );
}
