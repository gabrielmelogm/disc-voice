import { expect, it } from "vitest";
// The real loader, not the eager one the other tests are aliased to.
import { loadTranslations } from "@/i18n/lazyTranslations";

const namespaces = Object.keys(import.meta.glob("../locales/*.ts")).map(path => path.slice(path.lastIndexOf("/") + 1, -3)).sort();

it("downloads a language as a whole, with a table for every namespace", async () => {
  for (const locale of ["en", "es"] as const) {
    const loading = loadTranslations(locale);
    expect(loading).toBeInstanceOf(Promise);
    const tables = await loading;
    // A namespace is found by its file name: a mismatch would silently show Portuguese.
    expect(Object.keys(tables).sort()).toEqual(namespaces);
    expect(tables.chat.closeEsc).toBe(locale === "en" ? "Close (Esc)" : "Cerrar (Esc)");
  }
});
