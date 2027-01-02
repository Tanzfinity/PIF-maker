'use client';

import { useState } from 'react';
import { CheckRingIcon } from '@/components/ui/icons';
import { TextLink } from '@/components/ui/text-link';
import { useT } from '@/lib/i18n/client';

type Key = 'gb' | 'eu' | 'ni';

// prettier-ignore
const MARKETS: { key: Key; name: string; law: string; detail: string; link: string; href: string }[] = [ /* i18n */
  {
    key: 'gb',
    name: 'Great Britain',
    law: 'UK Cosmetics Regulation',
    detail: 'In Great Britain, cosmetic products are governed by the UK Cosmetics Regulation.',
    link: 'Product Information Files in the UK',
    href: '/uk-cosmetics-pif',
  },
  {
    key: 'eu',
    name: 'European Union',
    law: 'Regulation (EC) No 1223/2009',
    detail: 'In the European Union, cosmetic products are governed by Regulation (EC) No 1223/2009.',
    link: 'Product Information Files in the EU',
    href: '/eu-cosmetics-pif',
  },
  {
    key: 'ni',
    name: 'Northern Ireland',
    law: 'Regulation (EC) No 1223/2009',
    detail: 'In Northern Ireland, Regulation (EC) No 1223/2009 applies under the Windsor Framework.',
    link: 'Product Information Files in the UK',
    href: '/uk-cosmetics-pif',
  },
];

/** The three markets side by side. The switch marks one and shows its legal basis below the cards. */
export function Markets() {
  const t = useT();
  const [key, setKey] = useState<Key>('gb');
  const chosen = MARKETS.find((m) => m.key === key)!;
  return (
    <div className="flex flex-col gap-5">
      <fieldset className="flex w-fit max-w-full flex-wrap rounded-[0.625rem] bg-[#eff0f4] p-1 text-[0.9375rem]">
        <legend className="sr-only">{t('Market')}</legend>
        {MARKETS.map((m) => (
          <label
            key={m.key}
            className="cursor-pointer rounded-md px-3.5 py-1.5 font-medium text-muted has-checked:bg-surface has-checked:text-plum-900 has-checked:shadow-card has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-plum-600"
          >
            <input
              type="radio"
              name="market-shown"
              value={m.key}
              checked={m.key === key}
              onChange={() => setKey(m.key)}
              autoComplete="off"
              className="sr-only"
            />
            {t(m.name)}
          </label>
        ))}
      </fieldset>
      <ul className="grid gap-5 md:grid-cols-3">
        {MARKETS.map((m) => (
          <li
            key={m.key}
            className={`card flex flex-col transition-colors ${m.key === key ? 'border-plum-600 bg-[#fcfaff]' : ''}`}
          >
            <Flag market={m.key} />
            <h3 className="mt-3 text-base tracking-normal">{t(m.name)}</h3>
            <p className="text-[0.9375rem] text-muted">{t(m.law)}</p>
            <ul className="mt-4 flex flex-col gap-2 border-t border-line pt-4 text-[0.9375rem]">
              {[
                t('Its own list of required items'),
                t('Its own PIF for each product'),
                t('A field for your {system} reference', { system: m.key === 'gb' ? 'SCPN' : 'CPNP' }),
              ].map((text) => (
                <li key={text} className="flex gap-2.5">
                  <CheckRingIcon className="mt-0.5 h-4.5 w-4.5 shrink-0 text-sage-800" />
                  <span className="min-w-0">{text}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-2">
        <p aria-live="polite">{t(chosen.detail)}</p>
        <p>
          <TextLink href={chosen.href}>{t(chosen.link)}</TextLink>
        </p>
        <p className="max-w-[75ch] text-sm text-muted">
          {t(
            'These market profiles are drafts awaiting professional review. PIF Studio does not submit notifications for you.',
          )}
        </p>
      </div>
    </div>
  );
}

const STARS = Array.from({ length: 12 }, (_, i) => {
  const a = (i * Math.PI) / 6;
  return [Number((21 + 7 * Math.sin(a)).toFixed(2)), Number((14 - 7 * Math.cos(a)).toFixed(2))] as const;
});

/**
 * Small drawn flags beside the market's name. The Union Flag is the official flag in Northern Ireland
 * too; the older banner of the picture has no official status.
 */
function Flag({ market }: { market: Key }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 42 28"
      className="h-7 w-[2.625rem] overflow-hidden rounded-[0.1875rem] ring-1 ring-plum-900/10"
    >
      {market === 'eu' ? (
        <>
          <path fill="#039" d="M0 0h42v28H0z" />
          {STARS.map(([x, y]) => (
            <circle key={`${x}-${y}`} cx={x} cy={y} r="1.1" fill="#fc0" />
          ))}
        </>
      ) : (
        <>
          <path fill="#012169" d="M0 0h42v28H0z" />
          <path stroke="#fff" strokeWidth="5.6" d="m0 0 42 28M42 0 0 28" />
          <path stroke="#c8102e" strokeWidth="2" d="m0 0 42 28M42 0 0 28" />
          <path stroke="#fff" strokeWidth="9" d="M21 0v28M0 14h42" />
          <path stroke="#c8102e" strokeWidth="5.4" d="M21 0v28M0 14h42" />
        </>
      )}
    </svg>
  );
}
