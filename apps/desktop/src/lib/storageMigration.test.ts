import { beforeEach, describe, expect, it } from "vitest";
import { migrateStorage } from "./storageMigration";

describe("migrateStorage", () => {
  beforeEach(() => localStorage.clear());

  it("moves the Disc Voice keys to noxxie", () => {
    localStorage.setItem("discvoice.session", "token");
    localStorage.setItem("discvoice.voice.input", "mic");
    localStorage.setItem("other", "kept");
    migrateStorage(localStorage);
    expect(localStorage.getItem("noxxie.session")).toBe("token");
    expect(localStorage.getItem("noxxie.voice.input")).toBe("mic");
    expect(localStorage.getItem("discvoice.session")).toBeNull();
    expect(localStorage.getItem("other")).toBe("kept");
  });

  it("keeps what was already saved under the new name", () => {
    localStorage.setItem("discvoice.appearance", "light");
    localStorage.setItem("noxxie.appearance", "dark");
    migrateStorage(localStorage);
    expect(localStorage.getItem("noxxie.appearance")).toBe("dark");
    expect(localStorage.getItem("discvoice.appearance")).toBeNull();
  });
});
