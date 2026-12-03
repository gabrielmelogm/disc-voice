import { Fragment, createElement, useCallback, useSyncExternalStore, type ReactNode } from "react";
import { loadTranslations, type Tables } from "./lazyTranslations";

/**
 * Interface language. The texts live in `src/locales/<locale>/<namespace>.ts`:
 * Portuguese is the source, and the English and Spanish files must have the
 * same keys (TypeScript fails the build when one is missing or extra).
 *
 * Messages may carry `{name}` placeholders. A message with plural forms is
 * split into `key_one` and `key_other` and called as `t("key", { count })`.
 */
export const LOCALES = ["pt-BR", "en", "es"] as const;
export type Locale = (typeof LOCALES)[number];
/** What the account chose: a language, or null to follow the system. */
export type LanguagePreference = Locale | null;

export const FALLBACK_LOCALE: Locale = "pt-BR";

/** Each language by its own name, as the selector shows it. */
export const LOCALE_NAMES: Record<Locale, string> = {
  "pt-BR": "Português (Brasil)",
  en: "English",
  es: "Español",
};

const STORAGE_KEY = "noxxie.language";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** The first system language the app is translated into, or Portuguese. */
export function systemLocale(languages: readonly string[] = systemLanguages()): Locale {
  for (const tag of languages) {
    const base = tag.toLowerCase().split(/[-_]/)[0];
    if (base === "pt") return "pt-BR";
    if (base === "en") return "en";
    if (base === "es") return "es";
  }
  return FALLBACK_LOCALE;
}

function systemLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [];
}

function readSaved(): LanguagePreference {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return isLocale(saved) ? saved : null;
  } catch {
    return null;
  }
}

let preference: LanguagePreference = readSaved();
/** The language asked for; `current` follows once its texts are loaded. */
let wanted: Locale = preference ?? systemLocale();
let current: Locale = FALLBACK_LOCALE;
const listeners = new Set<() => void>();

/** English and Spanish texts, once downloaded; Portuguese is always in the bundle. */
const translations = new Map<Locale, Tables>();
const loading = new Map<Locale, Promise<void>>();
const loaded = (locale: Locale) => locale === FALLBACK_LOCALE || translations.has(locale);

/** Downloads a language's texts (once). */
export function loadLocale(locale: Locale): Promise<void> {
  if (loaded(locale)) return Promise.resolve();
  const pending = loading.get(locale);
  if (pending) return pending;
  const result = loadTranslations(locale as Exclude<Locale, "pt-BR">);
  if (!(result instanceof Promise)) { translations.set(locale, result); return Promise.resolve(); }
  const promise = result.then(tables => { translations.set(locale, tables); }).finally(() => loading.delete(locale));
  loading.set(locale, promise);
  return promise;
}

/** Resolves once the chosen language can be shown (or failed to load: Portuguese stays). */
export function languageReady(): Promise<void> {
  return loadLocale(wanted).catch(() => {});
}

function show(next: Locale) {
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

/** Switches once the language's texts are here, so a screen never shows half of each. */
function apply(next: Locale) {
  wanted = next;
  const pending = loadLocale(next);
  if (loaded(next)) { show(next); return; }
  pending.then(() => { if (wanted === next) show(next); }, () => {});
}

/** The language the interface is shown in now. */
export function getLocale(): Locale {
  return current;
}

export function getLanguagePreference(): LanguagePreference {
  return preference;
}

/**
 * Changes the language right away and remembers it on this device, so the
 * next start (and the sign-in screen) already uses it. The account keeps it
 * too: see `api.updateProfile({ language })`.
 */
export function setLanguagePreference(next: LanguagePreference) {
  preference = next;
  try {
    if (next) localStorage.setItem(STORAGE_KEY, next);
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* Storage unavailable: the choice lasts until the app closes. */ }
  apply(next ?? systemLocale());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

if (typeof window !== "undefined") {
  // Following the system: a new system language applies at once.
  window.addEventListener("languagechange", () => { if (!preference) apply(systemLocale()); });
}
apply(wanted);

/** The current language; the component updates when it changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

/* ------------------------------------------------------------------------ */
/* Messages                                                                  */
/* ------------------------------------------------------------------------ */

export type Messages = Record<string, string>;
/** A translation of `T`: the very same keys, each a string. */
export type Translation<T extends Messages> = { [K in keyof T]: string };

type PluralBase<K> = K extends `${infer B}_one` | `${infer B}_other` ? B : never;
/** Keys a message is called by: plural forms by their base name. */
export type MessageKey<T extends Messages> = Exclude<keyof T & string, `${string}_one` | `${string}_other`> | PluralBase<keyof T & string>;

export type Vars = Record<string, string | number>;
export type Translate<T extends Messages> = (key: MessageKey<T>, vars?: Vars) => string;

export interface Namespace<T extends Messages> {
  /** The Portuguese source, for typing keys. */
  readonly messages: { "pt-BR": T };
  /** Translates in the current language (outside components, or in handlers). */
  t: Translate<T>;
  /** Like `t`, with React nodes (links, bold names) in the placeholders. */
  rich: (key: MessageKey<T>, vars: Record<string, ReactNode>) => ReactNode;
}

const pluralRules = new Map<Locale, Intl.PluralRules>();
function pluralCategory(locale: Locale, count: number) {
  // CLDR counts 0 as singular in Portuguese, but the app says "0 arquivos",
  // as English and Spanish do.
  if (count === 0) return "other";
  let rules = pluralRules.get(locale);
  if (!rules) pluralRules.set(locale, rules = new Intl.PluralRules(locale));
  return rules.select(count);
}

function lookup(table: Messages, locale: Locale, key: string, vars?: Record<string, unknown>): string {
  const count = vars?.count;
  if (typeof count === "number") {
    const form = table[`${key}_${pluralCategory(locale, count)}`] ?? table[`${key}_other`];
    if (form !== undefined) return form;
  }
  const found = table[key];
  if (found !== undefined) return found;
  if (import.meta.env.DEV) console.warn(`[i18n] missing message "${key}"`);
  return key;
}

const PLACEHOLDER = /\{(\w+)\}/g;

function format(template: string, locale: Locale, vars?: Vars) {
  if (!vars) return template;
  return template.replace(PLACEHOLDER, (whole, name: string) => {
    const value = vars[name];
    if (value === undefined) return whole;
    return typeof value === "number" ? formatNumber(value, undefined, locale) : value;
  });
}

function formatRich(template: string, locale: Locale, vars: Record<string, ReactNode>): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of template.matchAll(PLACEHOLDER)) {
    if (match.index > last) parts.push(template.slice(last, match.index));
    const value = vars[match[1]];
    parts.push(value === undefined ? match[0] : typeof value === "number" ? formatNumber(value, undefined, locale) : value);
    last = match.index + match[0].length;
  }
  if (last < template.length) parts.push(template.slice(last));
  return createElement(Fragment, null, ...parts);
}

/**
 * Brings the translations of one area of the app together. Portuguese sets
 * the keys; the other languages must have exactly the same ones.
 */
export function defineMessages<T extends Messages>(namespace: string, source: T): Namespace<T>;
/** With every language at hand (tests, small tables). */
export function defineMessages<T extends Messages>(messages: { "pt-BR": T; en: Translation<T>; es: Translation<T> }): Namespace<T>;
/**
 * `namespace` is the file name under `src/locales/<locale>/`: English and Spanish
 * are downloaded only when chosen (`loadLocale`).
 */
export function defineMessages<T extends Messages>(first: string | { "pt-BR": T; en: Translation<T>; es: Translation<T> }, given?: T): Namespace<T> {
  const own = typeof first === "string" ? null : first as Record<Locale, Messages>;
  const source: Messages = own ? own["pt-BR"] : given!;
  const table = (locale: Locale): Messages => locale === FALLBACK_LOCALE ? source
    : (own ? own[locale] : translations.get(locale)?.[first as string]) ?? source;
  const t: Translate<T> = (key, vars) => {
    const locale = getLocale();
    return format(lookup(table(locale), locale, key, vars), locale, vars);
  };
  const rich = (key: MessageKey<T>, vars: Record<string, ReactNode>) => {
    const locale = getLocale();
    const count = typeof vars.count === "number" ? { count: vars.count } : undefined;
    return formatRich(lookup(table(locale), locale, key, count), locale, vars);
  };
  return { messages: { "pt-BR": source as T }, t, rich };
}

/**
 * The `t` of a namespace for a component, which renders again when the
 * language changes. Use the namespace's own `t` outside components.
 */
export function useT<T extends Messages>(namespace: Namespace<T>): Translate<T> & { rich: Namespace<T>["rich"]; locale: Locale } {
  const locale = useLocale();
  // A new function per language, so memoized values and effects that use it update.
  const t = useCallback<Translate<T>>((key, vars) => namespace.t(key, vars), [namespace, locale]);
  return Object.assign(t, { rich: namespace.rich, locale });
}

/* ------------------------------------------------------------------------ */
/* Dates and numbers                                                         */
/* ------------------------------------------------------------------------ */

type DateInput = Date | string | number;
const toDate = (value: DateInput) => (value instanceof Date ? value : new Date(value));

/** A date in the current language ("27 de novembro de 2026", "November 27, 2026"). */
export function formatDate(value: DateInput, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" }, locale = getLocale()) {
  return toDate(value).toLocaleDateString(locale, options);
}

/** The time of day in the current language ("14:05", "2:05 PM"). */
export function formatTime(value: DateInput, options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" }, locale = getLocale()) {
  return toDate(value).toLocaleTimeString(locale, options);
}

/** Date and time, for tooltips. */
export function formatDateTime(value: DateInput, options?: Intl.DateTimeFormatOptions, locale = getLocale()) {
  return toDate(value).toLocaleString(locale, options);
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions, locale = getLocale()) {
  return value.toLocaleString(locale, options);
}

/** "in 3 days", "há 2 horas". */
export function formatRelative(value: number, unit: Intl.RelativeTimeFormatUnit, options: Intl.RelativeTimeFormatOptions = { numeric: "always" }, locale = getLocale()) {
  return new Intl.RelativeTimeFormat(locale, options).format(value, unit);
}

/** Compares names for sorting, in the current language. */
export function compareText(a: string, b: string, locale = getLocale()) {
  return a.localeCompare(b, locale);
}

/** Lowercase for searching, in the current language. */
export function lower(text: string, locale = getLocale()) {
  return text.toLocaleLowerCase(locale);
}

/** Only in tests: start each test in the given language. */
export function resetLanguageForTests(locale: LanguagePreference = FALLBACK_LOCALE) {
  preference = locale;
  wanted = current = locale ?? systemLocale();
  void loadLocale(current);
}
