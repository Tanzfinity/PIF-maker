import Link from 'next/link';

// Dashboard navigation (CLAUDE.md §5).
const ITEMS: { label: string; href: string }[] = [
  { label: 'Overview', href: '/dashboard' },
  { label: 'Create PIF', href: '/dashboard/pifs/new' },
  { label: 'My PIF Library', href: '/dashboard/pifs' },
  { label: 'My Products', href: '/dashboard/products' },
  { label: 'Credits and Subscription', href: '/dashboard/credits' },
  { label: 'My Business', href: '/dashboard/business' },
  { label: 'Settings', href: '/dashboard/settings' },
];

export function DashboardNav() {
  return (
    <nav aria-label="Dashboard" className="flex flex-col gap-1 text-sm">
      {ITEMS.map((i) => (
        <Link key={i.label} href={i.href} className="rounded-md px-3 py-2 hover:bg-sage">
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
