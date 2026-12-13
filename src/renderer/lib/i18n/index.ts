import { useMemo, useSyncExternalStore } from 'react';
import { usePreferences } from '../../stores/preferences';
import { hour12For, setTimeFormatting } from '../time';
import { LOCALE_TAGS, resolveLocale, translate, translator, type Locale, type MessageKey, type MessageValues, type Translate } from './core';

// The React half of the i18n layer: `useT()` for components, `t()` for code
// outside React, and a subscription that keeps `<html lang>` and the date /
// time formatting in `lib/time` in step with the Language and Time format
// settings.

export * from './core';

function systemLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  return navigator.languages.length > 0 ? navigator.languages : [navigator.language];
}

function subscribeSystemLanguage(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('languagechange', onChange);
  return () => { window.removeEventListener('languagechange', onChange); };
}

function systemLanguageKey(): string {
  return systemLanguages().join(',');
}

/** The locale the UI renders in right now. */
export function currentLocale(): Locale {
  return resolveLocale(usePreferences.getState().language, systemLanguages());
}

/** Translate outside React (event handlers, stores). Prefer `useT()` in components. */
export function t(key: MessageKey, values?: MessageValues): string {
  return translate(currentLocale(), key, values);
}

/** Hook: the active locale. Re-renders when the Language setting or OS language changes. */
export function useLocale(): Locale {
  const language = usePreferences((s) => s.language);
  const sysKey = useSyncExternalStore(subscribeSystemLanguage, systemLanguageKey, () => '');
  return useMemo(() => resolveLocale(language, sysKey ? sysKey.split(',') : []), [language, sysKey]);
}

/** Hook: a `t(key, values)` bound to the active locale. */
export function useT(): Translate {
  const locale = useLocale();
  return useMemo(() => translator(locale), [locale]);
}

function apply(): void {
  const { language, time } = usePreferences.getState();
  const locale = resolveLocale(language, systemLanguages());
  setTimeFormatting({ locale: LOCALE_TAGS[locale], hour12: hour12For(time), now: translate(locale, 'time.now') });
  if (typeof document !== 'undefined') document.documentElement.lang = LOCALE_TAGS[locale];
}

let started = false;
/** Start following the Language / Time format settings. Idempotent. */
export function startI18n(): void {
  if (started) return;
  started = true;
  apply();
  usePreferences.subscribe((state, previous) => {
    if (state.language !== previous.language || state.time !== previous.time) apply();
  });
  if (typeof window !== 'undefined') window.addEventListener('languagechange', apply);
}
