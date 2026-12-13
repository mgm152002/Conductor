import { en, type MessageCatalog, type MessageKey } from './messages/en';
import { es } from './messages/es';
import { fr } from './messages/fr';
import { de } from './messages/de';
import { ja } from './messages/ja';
import { zh } from './messages/zh';

// The pure half of the i18n layer: catalogs, locale resolution and message
// formatting. No React and no store, so it is unit-testable under Node. The
// `useT()` hook and the `<html lang>` sync live in `./index.ts`.

export type { MessageKey, MessageCatalog };

export type Locale = 'en' | 'es' | 'fr' | 'de' | 'ja' | 'zh';
/** The Language setting: `system` follows the OS / browser language list. */
export type LanguagePreference = 'system' | Locale;

export const LOCALES: readonly Locale[] = ['en', 'es', 'fr', 'de', 'ja', 'zh'];

/** Each language named in itself, so it is findable whatever the current UI language. */
export const LOCALE_NAMES: Record<Locale, string> = {
  en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch', ja: '日本語', zh: '简体中文',
};

/** BCP 47 tag handed to `Intl` and `<html lang>`. */
export const LOCALE_TAGS: Record<Locale, string> = {
  en: 'en', es: 'es', fr: 'fr', de: 'de', ja: 'ja', zh: 'zh-CN',
};

export const CATALOGS: Record<Locale, Partial<MessageCatalog>> = { en, es, fr, de, ja, zh };

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === 'system' || (typeof value === 'string' && (LOCALES as readonly string[]).includes(value));
}

/** Map one BCP 47 tag ("fr-CA", "zh-Hans-CN") to a supported locale, if any. */
export function matchLocale(tag: string): Locale | null {
  const base = tag.toLowerCase().split(/[-_]/)[0] ?? '';
  return (LOCALES as readonly string[]).includes(base) ? (base as Locale) : null;
}

/**
 * Resolve the Language setting to a concrete locale. `system` takes the first
 * of the user's preferred languages Conductor ships, and English otherwise.
 */
export function resolveLocale(preference: LanguagePreference | undefined, preferred: readonly string[] = []): Locale {
  if (preference !== undefined && preference !== 'system' && LOCALES.includes(preference)) return preference;
  for (const tag of preferred) {
    const match = matchLocale(tag);
    if (match !== null) return match;
  }
  return 'en';
}

export type MessageValues = Record<string, string | number>;

/** Fill `{name}` placeholders; a placeholder with no value is left as written. */
export function interpolate(message: string, values?: MessageValues): string {
  if (values === undefined) return message;
  return message.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : String(value);
  });
}

/**
 * Look up `key` in `locale`, falling back to English when the locale has no
 * (or an empty) message, and to the key itself when English has none either.
 */
export function translate(
  locale: Locale,
  key: MessageKey,
  values?: MessageValues,
  catalogs: Record<Locale, Partial<MessageCatalog>> = CATALOGS,
): string {
  const message = catalogs[locale]?.[key] || catalogs.en[key] || en[key] || key;
  return interpolate(message, values);
}

export type Translate = (key: MessageKey, values?: MessageValues) => string;

/** Whether a dynamically built key (e.g. `settings.page.${id}`) exists in the catalog. */
export function isMessageKey(key: string): key is MessageKey {
  return Object.prototype.hasOwnProperty.call(en, key);
}

export function translator(locale: Locale): Translate {
  return (key, values) => translate(locale, key, values);
}
