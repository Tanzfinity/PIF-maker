'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useT } from '@/lib/i18n/client';
import { DashboardNav } from './nav';
import { CloseIcon, MenuIcon } from '@/components/ui/icons';
import { Emblem, Logo } from '@/components/ui/logo';

const FOCUSABLE =
  'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]):not([type="hidden"]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * Responsive dashboard frame: from the lg breakpoint the 232 px white sidebar is always visible and
 * there is no top bar. Below it, a slim header opens the same sidebar as a modal drawer: focus moves
 * into it, Tab is kept inside, Escape or the close button closes it and focus returns to the menu button.
 *
 * There is one sidebar in the DOM at any time, and the closed drawer is hidden with `visibility`, not
 * removed: the account block stays mounted (it tells autosave who is signed in), and its "unsaved
 * changes" question can still open after the drawer was closed.
 */
export function DashboardShell({ account, children }: { account: ReactNode; children: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) menuButton.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    drawer.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    // Leaving the small-screen layout (e.g. rotating a tablet) closes the drawer.
    const wide = window.matchMedia('(min-width: 1024px)');
    const onChange = () => wide.matches && setOpen(false);
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // A question opened from the drawer is modal itself and handles its own keys.
    if (!open || (e.target as HTMLElement).closest('dialog, [popover]')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab' || !drawer.current) return;
    const items = [...drawer.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // Following a link in the drawer closes it; focus then belongs to the new page.
  const onClick = (e: MouseEvent<HTMLElement>) => {
    if (open && (e.target as HTMLElement).closest('a[href]')) close(false);
  };

  return (
    <div className="flex min-h-full flex-1">
      {open && (
        <div aria-hidden="true" className="fixed inset-0 z-30 bg-plum-900/50 lg:hidden" onClick={() => close()} />
      )}
      <aside
        id="dashboard-sidebar"
        ref={drawer}
        onKeyDown={onKeyDown}
        onClick={onClick}
        {...(open ? { role: 'dialog', 'aria-modal': true, 'aria-label': t('Navigation') } : {})}
        className={`${
          open ? 'shadow-xl' : 'invisible'
        } fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] shrink-0 flex-col gap-6 overflow-y-auto border-r border-line bg-surface px-3.5 py-6 lg:visible lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:w-58 lg:shadow-none [&_dialog]:visible`}
      >
        <div className="flex items-center justify-between px-2">
          <Link href="/dashboard" className="rounded-sm">
            <Logo variant="compact" className="h-10 w-auto" priority />
          </Link>
          {open && (
            <button
              type="button"
              onClick={() => close()}
              className="rounded-md p-1.5 text-muted hover:bg-lavender-100 hover:text-plum-900 lg:hidden"
              aria-label={t('Close navigation')}
            >
              <CloseIcon />
            </button>
          )}
        </div>
        <DashboardNav />
        <div className="mt-auto border-t border-line px-3 pt-4">{account}</div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-line bg-surface px-4 py-2 sm:px-6 lg:hidden">
          <button
            ref={menuButton}
            type="button"
            onClick={() => setOpen(true)}
            aria-expanded={open}
            aria-controls="dashboard-sidebar"
            className="-ml-2 rounded-md p-2 text-plum-900 hover:bg-plum-50"
          >
            <MenuIcon />
            <span className="sr-only">{t('Menu')}</span>
          </button>
          <Link href="/dashboard" className="shrink-0 rounded-sm">
            <Emblem className="h-8 w-auto" />
          </Link>
        </header>
        <main
          id="main-content"
          tabIndex={-1}
          className="w-full max-w-[1720px] flex-1 px-4 pt-6 pb-12 outline-none sm:px-6 lg:px-11 lg:pt-8"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
