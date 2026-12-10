// i18n: English live; Shona (sn) and Ndebele (nd) catalogues are i18n-ready
// and fall back to English per key until translations are approved (D15).
import { en, type MessageKey } from './en';
import { nd } from './nd';
import { sn } from './sn';

export const LOCALES = ['en', 'sn', 'nd'] as const;
export type Locale = (typeof LOCALES)[number];
export type { MessageKey };

export type Catalogue = Partial<Record<MessageKey, string>>;

export const catalogues: Record<Locale, Catalogue> = {
  en,
  sn,
  nd,
};

export class MissingMessageError extends Error {
  constructor(key: string, detail?: string) {
    super(detail ? `i18n ${key}: ${detail}` : `i18n: missing message key ${key}`);
    this.name = 'MissingMessageError';
  }
}

const PLACEHOLDER = /\{(\w+)\}/g;

export function placeholdersOf(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER)].map((m) => m[1] ?? '').sort();
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

export function t(key: MessageKey, params: Record<string, string> = {}, locale: Locale = 'en'): string {
  const template = catalogues[locale][key] ?? en[key];
  if (template === undefined) throw new MissingMessageError(key);
  return template.replace(PLACEHOLDER, (_m, name: string) => {
    const value = params[name];
    if (value === undefined) throw new MissingMessageError(key, `missing param {${name}}`);
    return value;
  });
}

/** True when `key` is a catalogue key (for codes mapped to messages at run time). */
export function hasMessage(key: string): key is MessageKey {
  return Object.prototype.hasOwnProperty.call(en, key);
}

const INTL_LOCALE: Record<Locale, string> = { en: 'en-ZW', sn: 'sn-ZW', nd: 'nd-ZW' };

/**
 * "4 November 2026". A plain date (YYYY-MM-DD) is shown as written; a timestamp
 * is shown on the Harare calendar, so server and browser render the same day.
 * Unparseable input is returned unchanged.
 */
export function formatDate(value: string, locale: Locale = 'en'): string {
  const plain = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const d = new Date(plain ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(d.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(INTL_LOCALE[locale], { day: 'numeric', month: 'long', year: 'numeric', timeZone: plain ? 'UTC' : 'Africa/Harare' }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}
