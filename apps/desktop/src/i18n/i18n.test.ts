import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { createElement } from "react";
import {
  defineMessages, formatDate, formatTime, getLanguagePreference, getLocale, resetLanguageForTests,
  setLanguagePreference, systemLocale, useT,
} from "@/i18n";

const sample = defineMessages({
  "pt-BR": { hello: "Olá, {name}!", files_one: "{count} arquivo", files_other: "{count} arquivos", by: "por {who}" },
  en: { hello: "Hello, {name}!", files_one: "{count} file", files_other: "{count} files", by: "by {who}" },
  es: { hello: "¡Hola, {name}!", files_one: "{count} archivo", files_other: "{count} archivos", by: "por {who}" },
});

afterEach(() => localStorage.clear());

describe("system language", () => {
  it("picks the first supported language and falls back to Portuguese", () => {
    expect(systemLocale(["en-US", "pt-BR"])).toBe("en");
    expect(systemLocale(["pt-PT"])).toBe("pt-BR");
    expect(systemLocale(["es-MX"])).toBe("es");
    expect(systemLocale(["fr-FR", "es_ES"])).toBe("es");
    expect(systemLocale(["de-DE"])).toBe("pt-BR");
    expect(systemLocale([])).toBe("pt-BR");
  });
});

describe("messages", () => {
  it("fills placeholders and plural forms in the current language", () => {
    expect(sample.t("hello", { name: "Ana" })).toBe("Olá, Ana!");
    expect(sample.t("files", { count: 1 })).toBe("1 arquivo");
    expect(sample.t("files", { count: 0 })).toBe("0 arquivos");
    expect(sample.t("files", { count: 1200 })).toBe("1.200 arquivos");
    setLanguagePreference("en");
    expect(sample.t("files", { count: 1200 })).toBe("1,200 files");
    expect(sample.t("files", { count: 1 })).toBe("1 file");
    setLanguagePreference("es");
    expect(sample.t("hello", { name: "Ana" })).toBe("¡Hola, Ana!");
  });

  it("keeps the choice on the device, and null follows the system", () => {
    setLanguagePreference("es");
    expect(localStorage.getItem("noxxie.language")).toBe("es");
    expect(document.documentElement.lang).toBe("es");
    setLanguagePreference(null);
    expect(getLanguagePreference()).toBeNull();
    expect(localStorage.getItem("noxxie.language")).toBeNull();
    expect(getLocale()).toBe(systemLocale());
  });

  it("updates components at once when the language changes", () => {
    function Greeting() {
      const t = useT(sample);
      return createElement("p", null, t("hello", { name: "Bia" }), " ", t.rich("by", { who: createElement("strong", null, "Caio") }));
    }
    render(createElement(Greeting));
    expect(screen.getByText(/Olá, Bia!/)).toBeInTheDocument();
    act(() => setLanguagePreference("en"));
    expect(screen.getByText(/Hello, Bia!/)).toBeInTheDocument();
    expect(screen.getByText("Caio").tagName).toBe("STRONG");
    expect(screen.getByText(/by/)).toBeInTheDocument();
  });
});

describe("dates", () => {
  const date = new Date(2026, 10, 27, 14, 5);

  it("follow the selected language", () => {
    resetLanguageForTests("pt-BR");
    expect(formatDate(date)).toBe("27 de novembro de 2026");
    expect(formatTime(date)).toBe("14:05");
    resetLanguageForTests("en");
    expect(formatDate(date)).toBe("November 27, 2026");
    expect(formatTime(date)).toMatch(/02:05\s?PM/);
    resetLanguageForTests("es");
    expect(formatDate(date)).toBe("27 de noviembre de 2026");
  });
});
