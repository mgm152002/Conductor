// Date and time formatting. The active locale, 12/24-hour choice and the
// translated "now" are set by the i18n layer (`lib/i18n`, from the Language
// and Time format settings) through `setTimeFormatting`; until then the
// system defaults apply, so this module stays usable without React or stores.

export interface TimeFormatting {
  /** BCP 47 tag for `Intl`; undefined uses the system locale. */
  locale: string | undefined;
  /** Forced 12- or 24-hour clock; undefined follows the locale. */
  hour12: boolean | undefined;
  /** Label for "just now" in `relativeTime`. */
  now: string;
}

let formatting: TimeFormatting = { locale: undefined, hour12: undefined, now: 'now' };

export function setTimeFormatting(next: Partial<TimeFormatting>): void {
  formatting = { ...formatting, ...next };
}

export function getTimeFormatting(): TimeFormatting {
  return formatting;
}

/** `time` preference ('system' | '12' | '24') to Intl's `hour12`. */
export function hour12For(time: 'system' | '12' | '24'): boolean | undefined {
  return time === 'system' ? undefined : time === '12';
}

function hourOption(): Intl.DateTimeFormatOptions {
  return formatting.hour12 === undefined ? {} : { hour12: formatting.hour12 };
}

function compactUnit(value: number, unit: 'minute' | 'hour' | 'day', fallback: string): string {
  const locale = formatting.locale;
  // English keeps the established compact "5m / 3h / 2d"; other locales use
  // Intl's narrow units ("5 min", "5 Std.", "5分钟").
  if (locale === undefined || locale.toLowerCase().startsWith('en')) return fallback;
  try {
    return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);
  } catch {
    return fallback;
  }
}

/** Compact relative time: "now", "5m", "3h", "2d", or a short date. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return formatting.now;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return compactUnit(minutes, 'minute', `${minutes}m`);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return compactUnit(hours, 'hour', `${hours}h`);
  const days = Math.round(hours / 24);
  if (days < 7) return compactUnit(days, 'day', `${days}d`);
  return new Date(then).toLocaleDateString(formatting.locale, { month: 'short', day: 'numeric' });
}

/** Full date and time in the active locale and clock, e.g. tooltips. */
export function formatDateTime(value: string | number | Date, options: Intl.DateTimeFormatOptions = {}): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(formatting.locale, { ...options, ...hourOption() });
}

/** Clock time only ("14:05" / "2:05 PM") in the active locale and clock. */
export function formatClock(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(formatting.locale, { hour: 'numeric', minute: '2-digit', ...hourOption() });
}

/** "12s", "3m 4s", "1h 2m". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}
