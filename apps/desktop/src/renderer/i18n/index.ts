import { useSyncExternalStore } from 'react';
import type { Locale } from '@nabu/shared';
import { en, type MessageKey, type Messages } from './locales/en';
import { tr } from './locales/tr';
import { es } from './locales/es';
import { pt } from './locales/pt';
import { fr } from './locales/fr';
import { de } from './locales/de';
import { it } from './locales/it';
import { nl } from './locales/nl';
import { pl } from './locales/pl';
import { ru } from './locales/ru';
import { uk } from './locales/uk';
import { ar } from './locales/ar';
import { hi } from './locales/hi';
import { id } from './locales/id';
import { ja } from './locales/ja';
import { ko } from './locales/ko';
import { zh } from './locales/zh';

// Small, dependency-free i18n: typed catalogs, {name} placeholders, Intl for dates and units.

const CATALOGS: Record<Locale, Messages> = { en, tr, es, pt, fr, de, it, nl, pl, ru, uk, ar, hi, id, ja, ko, zh };

/** Shown in the language picker, each in its own language. */
export const LOCALES: { code: Locale; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'es', name: 'Español' },
  { code: 'pt', name: 'Português' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
  { code: 'it', name: 'Italiano' },
  { code: 'nl', name: 'Nederlands' },
  { code: 'pl', name: 'Polski' },
  { code: 'ru', name: 'Русский' },
  { code: 'uk', name: 'Українська' },
  { code: 'ar', name: 'العربية' },
  { code: 'hi', name: 'हिन्दी' },
  { code: 'id', name: 'Bahasa Indonesia' },
  { code: 'ja', name: '日本語' },
  { code: 'ko', name: '한국어' },
  { code: 'zh', name: '简体中文' },
];

const RTL = new Set<Locale>(['ar']);

export function isLocale(x: unknown): x is Locale {
  return typeof x === 'string' && x in CATALOGS;
}

/** Best match for the OS/browser languages, English otherwise. */
export function detectLocale(langs: readonly string[] = navigator.languages ?? [navigator.language]): Locale {
  for (const l of langs) {
    const base = l.toLowerCase().split('-')[0];
    if (isLocale(base)) return base;
  }
  return 'en';
}

let current: Locale = detectLocale();
const listeners = new Set<() => void>();

function apply(l: Locale) {
  document.documentElement.lang = l;
  document.documentElement.dir = RTL.has(l) ? 'rtl' : 'ltr';
  window.nabu?.setLocale?.(l);
}
apply(current);

export function getLocale(): Locale {
  return current;
}

export function setLocale(l: Locale): void {
  if (l === current) return;
  current = l;
  apply(l);
  listeners.forEach((fn) => fn());
}

/** Re-render the caller when the language changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
  );
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const s = CATALOGS[current][key] ?? en[key];
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export function timeAgo(ts: number | null): string {
  if (!ts) return '—';
  const rtf = new Intl.RelativeTimeFormat(current, { numeric: 'auto', style: 'short' });
  const s = Math.round((ts - Date.now()) / 1000);
  if (Math.abs(s) < 60) return rtf.format(0, 'second');
  if (Math.abs(s) < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (Math.abs(s) < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

export function seconds(n: number): string {
  return new Intl.NumberFormat(current, { style: 'unit', unit: 'second', unitDisplay: 'short', maximumFractionDigits: 1 }).format(n);
}

export function formatWhen(ts: number): string {
  return new Intl.DateTimeFormat(current, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(ts);
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat(current).format(n);
}
