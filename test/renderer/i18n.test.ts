import { afterEach, describe, expect, it } from 'vitest';
import {
  CATALOGS, LOCALES, LOCALE_NAMES, LOCALE_TAGS, interpolate, isLanguagePreference, isMessageKey, matchLocale, resolveLocale, translate,
} from '../../src/renderer/lib/i18n/core';
import { en } from '../../src/renderer/lib/i18n/messages/en';
import { formatClock, formatDateTime, hour12For, relativeTime, setTimeFormatting } from '../../src/renderer/lib/time';

const placeholders = (message: string): string[] => [...message.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

describe('message catalogs', () => {
  const englishKeys = Object.keys(en).sort();

  it.each(LOCALES)('%s has exactly the English keys', (locale) => {
    expect(Object.keys(CATALOGS[locale]).sort()).toEqual(englishKeys);
  });

  it.each(LOCALES)('%s keeps every placeholder of the English message and has no empty message', (locale) => {
    for (const key of englishKeys) {
      const message = CATALOGS[locale][key as keyof typeof en];
      expect(message, `${locale} ${key}`).toBeTruthy();
      expect(placeholders(message!), `${locale} ${key}`).toEqual(placeholders(en[key as keyof typeof en]));
    }
  });

  it('names every locale and gives it an Intl tag', () => {
    for (const locale of LOCALES) {
      expect(LOCALE_NAMES[locale]).not.toBe('');
      expect(() => new Intl.DateTimeFormat(LOCALE_TAGS[locale])).not.toThrow();
    }
    expect(LOCALE_NAMES).toEqual({ en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch', ja: '日本語', zh: '简体中文' });
  });
});

describe('translate', () => {
  it('returns the message for the locale', () => {
    expect(translate('fr', 'nav.settings')).toBe('Réglages');
    expect(translate('ja', 'nav.settings')).toBe('設定');
    expect(translate('en', 'nav.settings')).toBe('Settings');
  });

  it('falls back to English when the locale has no or an empty message', () => {
    const catalogs = { ...CATALOGS, de: { 'nav.settings': '' }, es: {} };
    expect(translate('de', 'nav.settings', undefined, catalogs)).toBe('Settings');
    expect(translate('es', 'nav.search', undefined, catalogs)).toBe('Search');
  });

  it('interpolates values, including numbers, and leaves unknown placeholders alone', () => {
    expect(translate('en', 'palette.newThreadIn', { name: 'Atlas' })).toBe('New thread in Atlas');
    expect(translate('de', 'sidebar.waitingOnYou', { count: 3 })).toBe('3 warten auf dich');
    expect(interpolate('{a} and {b}', { a: 1 })).toBe('1 and {b}');
    expect(interpolate('no values {x}')).toBe('no values {x}');
  });

  it('recognises dynamic keys', () => {
    expect(isMessageKey('settings.page.appearance')).toBe(true);
    expect(isMessageKey('settings.page.nope')).toBe(false);
    expect(isMessageKey('toString')).toBe(false);
  });
});

describe('resolveLocale', () => {
  it('uses an explicit choice', () => {
    expect(resolveLocale('de', ['ja-JP'])).toBe('de');
  });

  it('follows the system language list for System, first supported wins', () => {
    expect(resolveLocale('system', ['pt-BR', 'fr-CA', 'de'])).toBe('fr');
    expect(resolveLocale('system', ['zh-Hans-CN'])).toBe('zh');
    expect(resolveLocale('system', ['ko-KR'])).toBe('en');
    expect(resolveLocale(undefined, [])).toBe('en');
  });

  it('matches tags and validates stored preferences', () => {
    expect(matchLocale('ES_mx')).toBe('es');
    expect(matchLocale('')).toBeNull();
    expect(isLanguagePreference('system')).toBe(true);
    expect(isLanguagePreference('ja')).toBe(true);
    expect(isLanguagePreference('pt')).toBe(false);
    expect(isLanguagePreference(3)).toBe(false);
  });
});

describe('locale-aware time formatting', () => {
  afterEach(() => { setTimeFormatting({ locale: undefined, hour12: undefined, now: 'now' }); });
  const now = Date.parse('2026-11-28T12:00:00.000Z');

  it('keeps the compact English form', () => {
    setTimeFormatting({ locale: 'en' });
    expect(relativeTime('2026-11-28T11:55:00.000Z', now)).toBe('5m');
    expect(relativeTime('2026-11-28T09:00:00.000Z', now)).toBe('3h');
    expect(relativeTime('2026-11-26T12:00:00.000Z', now)).toBe('2d');
  });

  it('uses the translated "now" and Intl units for other languages', () => {
    setTimeFormatting({ locale: 'zh-CN', now: '刚刚' });
    expect(relativeTime('2026-11-28T11:59:50.000Z', now)).toBe('刚刚');
    expect(relativeTime('2026-11-28T11:55:00.000Z', now)).toBe(new Intl.NumberFormat('zh-CN', { style: 'unit', unit: 'minute', unitDisplay: 'narrow' }).format(5));
    expect(relativeTime('2026-11-01T12:00:00.000Z', now)).toBe(new Date('2026-11-01T12:00:00.000Z').toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' }));
  });

  it('applies the 12/24-hour preference', () => {
    expect(hour12For('system')).toBeUndefined();
    expect(hour12For('12')).toBe(true);
    expect(hour12For('24')).toBe(false);
    setTimeFormatting({ locale: 'en-US', hour12: false });
    expect(formatClock('2026-11-28T15:05:00')).toMatch(/^15:05$/);
    setTimeFormatting({ locale: 'de', hour12: true });
    expect(formatDateTime('2026-11-28T15:05:00', { hour: 'numeric', minute: '2-digit' })).toMatch(/3:05/);
    expect(formatDateTime('not a date')).toBe('');
  });
});
