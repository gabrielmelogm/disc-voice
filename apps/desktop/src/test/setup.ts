import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { resetLanguageForTests } from "@/i18n";

// jsdom reports English as the system language; tests read the Portuguese
// texts, also from modules loaded again after `vi.resetModules()`.
Object.defineProperty(navigator, "languages", { configurable: true, get: () => ["pt-BR"] });
Object.defineProperty(navigator, "language", { configurable: true, get: () => "pt-BR" });
beforeEach(() => resetLanguageForTests("pt-BR"));

// jsdom has no canvas (and logs an error for each try): drawings such as the
// reaction sparks just don't happen.
HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
