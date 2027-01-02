'use client';

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from 'react';
import { saveLanguage } from '@/app/_actions/language';
import { buttonClass, controlClass } from '@/components/ui/form';
import { ChevronDownIcon, GlobeIcon } from '@/components/ui/icons';
import { useLanguageChoice, useT, type LanguageChoice } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/locales';

const LOOK = {
  header: 'rounded-lg px-2.5 py-2 text-sm text-plum-900 hover:bg-plum-50',
  sidebar: 'w-full rounded-lg px-2.5 py-2 text-sm text-night-text hover:bg-night-raised hover:text-white',
  footer: 'rounded-lg border border-white/25 bg-white/10 px-3 py-2 text-sm text-white hover:bg-white/15',
};

/**
 * Country and interface language. The panel is a native popover and the form a server action, so it
 * also works without JavaScript (the languages are then not reordered for a new country). With
 * JavaScript the form is only in the page while the panel is open. `look` fits the button to its place:
 * a light header, the dark sidebar or the dark footer. Do not place it inside another form.
 */
export function LanguageSwitcher({ look = 'header' }: { look?: keyof typeof LOOK }) {
  const t = useT();
  const choice = useLanguageChoice();
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  // Opened before the page's script was ready: the toggle event was missed.
  useEffect(() => {
    if (panel.current?.matches(':popover-open')) setOpen(true);
  }, []);

  if (!choice) return null;
  const form = <LanguageForm id={id} choice={choice} onSaved={() => panel.current?.hidePopover()} />;
  return (
    <>
      <button type="button" popoverTarget={id} className={`inline-flex items-center gap-2.5 text-left ${LOOK[look]}`}>
        <GlobeIcon className="h-4.5 w-4.5 shrink-0 opacity-75" />
        <span className="sr-only">{t('Language:')} </span>
        <span lang={t.locale}>{choice.languages.find((l) => l.code === t.locale)?.name}</span>
        <ChevronDownIcon className={`h-4 w-4 shrink-0 opacity-75 ${look === 'sidebar' ? 'ml-auto' : ''}`} />
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        onToggle={(e) => setOpen(e.newState === 'open')}
        role="dialog"
        aria-labelledby={`${id}-title`}
        className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-6 text-left text-sm text-ink backdrop:bg-plum-900/50"
      >
        {open ? form : <noscript>{form}</noscript>}
      </div>
    </>
  );
}

function LanguageForm({ id, choice, onSaved }: { id: string; choice: LanguageChoice; onSaved: () => void }) {
  const t = useT();
  const [country, setCountry] = useState<string>(choice.country ?? choice.suggestedCountry ?? '');
  const [language, setLanguage] = useState<Locale>(t.locale);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();

  const nameOf = (code: Locale) => choice.languages.find((l) => l.code === code)?.name ?? code;
  const official = choice.countries.find((c) => c.code === country)?.languages ?? [];
  const others = choice.languages.map((l) => l.code).filter((c) => c !== 'en' && !official.includes(c));
  if (!official.includes('en')) others.unshift('en');

  const onCountry = (code: string) => {
    setCountry(code);
    const languages = choice.countries.find((c) => c.code === code)?.languages;
    if (languages && !languages.includes(language)) setLanguage(languages[0]);
  };

  // Submitted here and not through React's form action, which would reset the form afterwards.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setFailed(false);
    startTransition(async () => {
      try {
        await saveLanguage(data);
        onSaved();
      } catch {
        setFailed(true);
      }
    });
  };

  const option = (code: Locale) => (
    <option key={code} value={code} lang={code}>
      {nameOf(code)}
    </option>
  );

  return (
    <form action={saveLanguage} onSubmit={onSubmit} className="flex flex-col gap-5">
      <h2 id={`${id}-title`} className="text-xl">
        {t('Country and language')}
      </h2>
      <input type="hidden" name="suggestedCountry" value={choice.suggestedCountry ?? ''} />
      <label className="flex flex-col gap-1.5 font-medium">
        {t('Country')}
        <select
          name="country"
          autoFocus
          value={country}
          onChange={(e) => onCountry(e.target.value)}
          className={`${controlClass} w-full`}
        >
          <option value="">{t('No country chosen')}</option>
          {choice.countries.map((c) => (
            <option key={c.code} value={c.code} lang={c.languages[0]}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5 font-medium">
        {t('Language')}
        <select
          name="locale"
          value={language}
          onChange={(e) => setLanguage(e.target.value as Locale)}
          className={`${controlClass} w-full`}
        >
          {official.length > 0 && (
            <optgroup label={t('Official languages of this country')}>{official.map(option)}</optgroup>
          )}
          <optgroup label={official.length > 0 ? t('Other languages') : t('All languages')}>
            {others.map(option)}
          </optgroup>
        </select>
      </label>
      <p className="text-muted">
        {t('This changes the language of the app. Your own text and your PIF documents are not translated.')}
      </p>
      <p role="alert" className="text-red-800 empty:hidden">
        {failed && t('The language could not be saved. Check your connection and try again.')}
      </p>
      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" popoverTarget={id} popoverTargetAction="hide" className={buttonClass('secondary')}>
          {t('Cancel')}
        </button>
        <button type="submit" disabled={pending} className={buttonClass('primary')}>
          {pending ? t('Saving…') : t('Save')}
        </button>
      </div>
    </form>
  );
}
