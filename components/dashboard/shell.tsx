'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { DashboardNav } from './nav';
import { CloseIcon, MenuIcon } from '@/components/ui/icons';
import { Emblem, Logo } from '@/components/ui/logo';

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Responsive dashboard frame (references R4.1, R5): from the lg breakpoint the 240 px plum sidebar
 * with the reverse logo is always visible. Below it,
 * the same navigation opens as a modal drawer from the menu button: focus moves into it, Tab is
 * kept inside, Escape or the close button closes it and focus returns to the menu button.
 * There is one navigation in the DOM at any time.
 */
export function DashboardShell({ topBar, children }: { topBar: ReactNode; children: ReactNode }) {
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
    if (!open) return;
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

  return (
    <div className="flex min-h-full flex-1">
      {open && (
        <div aria-hidden="true" className="fixed inset-0 z-30 bg-plum-900/50 lg:hidden" onClick={() => close()} />
      )}
      <aside
        id="dashboard-sidebar"
        ref={drawer}
        onKeyDown={onKeyDown}
        {...(open ? { role: 'dialog', 'aria-modal': true, 'aria-label': 'Navigation' } : {})}
        className={`${
          open ? 'fixed inset-y-0 left-0 z-40 flex shadow-xl' : 'hidden'
        } w-72 max-w-[85vw] shrink-0 flex-col overflow-y-auto bg-plum-700 text-white lg:flex lg:w-60 lg:overflow-visible lg:shadow-none`}
      >
        <div className="flex flex-col gap-8 px-3 py-6 lg:sticky lg:top-0 lg:max-h-screen lg:overflow-y-auto">
          <div className="flex items-center justify-between px-2">
            <Link
              href="/dashboard"
              onClick={() => open && close(false)}
              className="rounded-sm focus-visible:outline-lavender"
            >
              <Logo tone="reverse" variant="compact" className="h-10 w-auto" priority />
            </Link>
            {open && (
              <button
                type="button"
                onClick={() => close()}
                className="rounded-md p-1.5 text-white/80 hover:bg-white/10 hover:text-white focus-visible:outline-lavender lg:hidden"
                aria-label="Close navigation"
              >
                <CloseIcon />
              </button>
            )}
          </div>
          <DashboardNav onNavigate={open ? () => close(false) : undefined} />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-16 items-center gap-3 border-b border-line bg-ivory px-4 py-3 sm:px-6 lg:px-10">
          <button
            ref={menuButton}
            type="button"
            onClick={() => setOpen(true)}
            aria-expanded={open}
            aria-controls="dashboard-sidebar"
            className="rounded-md p-2 text-plum-900 hover:bg-plum-50 lg:hidden"
          >
            <MenuIcon />
            <span className="sr-only">Menu</span>
          </button>
          <Link href="/dashboard" className="shrink-0 rounded-sm lg:hidden">
            <Emblem className="h-8 w-auto" />
          </Link>
          <div className="min-w-0 flex-1">{topBar}</div>
        </header>
        <main id="main-content" tabIndex={-1} className="flex-1 px-4 py-6 outline-none sm:px-6 sm:py-8 lg:px-10">
          {children}
        </main>
      </div>
    </div>
  );
}
