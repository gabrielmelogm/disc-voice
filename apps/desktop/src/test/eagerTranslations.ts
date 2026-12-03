import type { Messages } from "@/i18n";
import { namespaceOf, type Tables } from "@/i18n/lazyTranslations";

// Tests switch languages synchronously: every language is loaded up front
// (aliased over `src/i18n/lazyTranslations.ts` in `vite.config.ts`).
const files = {
  en: import.meta.glob<{ default: Messages }>("../locales/en/*.ts", { eager: true }),
  es: import.meta.glob<{ default: Messages }>("../locales/es/*.ts", { eager: true }),
};

export { namespaceOf };
export type { Tables };

export function loadTranslations(locale: keyof typeof files): Promise<Tables> | Tables {
  return Object.fromEntries(Object.entries(files[locale]).map(([path, module]) => [namespaceOf(path), module.default]));
}
