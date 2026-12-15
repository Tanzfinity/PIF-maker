import Link from 'next/link';

// Dashboard navigation (CLAUDE.md §5). Sections built in later milestones are shown but inactive.
const ITEMS: { label: string; href?: string }[] = [
  { label: 'Overview', href: '/dashboard' },
  { label: 'Create PIF' },
  { label: 'My PIF Library' },
  { label: 'My Products' },
  { label: 'Credits and Subscription', href: '/dashboard/credits' },
  { label: 'My Business' },
  { label: 'Settings' },
];

export function DashboardNav() {
  return (
    <nav aria-label="Dashboard" className="flex flex-col gap-1 text-sm">
      {ITEMS.map((i) =>
        i.href ? (
          <Link key={i.label} href={i.href} className="rounded-md px-3 py-2 hover:bg-sage">
            {i.label}
          </Link>
        ) : (
          <span
            key={i.label}
            aria-disabled="true"
            className="cursor-default px-3 py-2 text-ink/40"
            title="Available in a later release"
          >
            {i.label}
          </span>
        ),
      )}
    </nav>
  );
}
