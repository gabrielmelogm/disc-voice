import { afterEach, describe, expect, it } from "vitest";
import { resetLanguageForTests, setLanguagePreference } from "@/i18n";
import { expiresIn, INVITE_LIFETIMES, INVITE_MAX_USES, usesLabel, usesLimit } from "./invites";
import { PERMISSION_OPTIONS } from "./roles";

const now = Date.parse("2026-11-30T10:00:00Z");

describe("invite texts in other languages", () => {
  afterEach(() => resetLanguageForTests());

  it("follows the chosen language", () => {
    setLanguagePreference("en");
    expect(expiresIn("2026-12-30T10:00:00Z", now)).toBe("expires in 30 days");
    expect(usesLabel(0, null)).toBe("0 uses");
    expect(usesLabel(1, 5)).toBe("1 of 5 uses");
    expect(usesLimit(1)).toBe("works for 1 person");
    expect(INVITE_LIFETIMES[0].label).toBe("1 hour");
    expect(INVITE_MAX_USES.map(option => option.label).slice(0, 3)).toEqual(["No limit", "1 use", "5 uses"]);
    expect(PERMISSION_OPTIONS.find(option => option.id === "manageChannels")?.label).toBe("Manage Channels");

    setLanguagePreference("es");
    expect(expiresIn("2026-11-30T15:30:00Z", now)).toBe("vence dentro de 5 horas");
    expect(usesLabel(3, 10)).toBe("3 de 10 usos");
    expect(usesLimit(null)).toBe("no tiene límite de usos");
    expect(PERMISSION_OPTIONS.find(option => option.id === "manageChannels")?.label).toBe("Gestionar canales");
  });
});
