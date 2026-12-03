import type { Messages } from "./index";

/** A language's texts, by namespace (the file name under `src/locales/<locale>/`). */
export type Tables = Record<string, Messages>;

// Only the language in use is downloaded: each one is a chunk of its own (see `manualChunks`).
const files = {
  en: import.meta.glob<{ default: Messages }>("../locales/en/*.ts"),
  es: import.meta.glob<{ default: Messages }>("../locales/es/*.ts"),
};

export const namespaceOf = (path: string) => path.slice(path.lastIndexOf("/") + 1, -".ts".length);

/** Loads every text of a language other than Portuguese (which is always in the bundle). */
export function loadTranslations(locale: keyof typeof files): Promise<Tables> | Tables {
  return Promise.all(Object.entries(files[locale]).map(async ([path, load]) => [namespaceOf(path), (await load()).default] as const))
    .then(entries => Object.fromEntries(entries));
}
