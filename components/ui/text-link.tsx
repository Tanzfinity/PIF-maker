import Link from 'next/link';
import type { ComponentProps } from 'react';

/** An underlined text link, for links in running text and beside buttons. */
export function TextLink({ className = '', ...props }: ComponentProps<typeof Link>) {
  return (
    <Link
      {...props}
      className={`font-medium text-plum-700 underline decoration-plum-600/40 underline-offset-4 hover:text-plum-800 hover:decoration-plum-700 ${className}`}
    />
  );
}
