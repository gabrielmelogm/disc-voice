import { afterEach, describe, expect, it } from "vitest";
import { resetLanguageForTests } from "@/i18n";
import { statusLabel } from "@/lib/presence";
import { COMMANDS, commandName, findCommand, matchCommands } from "./commands";

const command = (name: string) => COMMANDS.find(c => c.name === name)!;

describe("commands in other languages", () => {
  afterEach(() => resetLanguageForTests());

  it("shows the names and texts in the current language", () => {
    resetLanguageForTests("en");
    expect(commandName(command("sair"))).toBe("leave");
    expect(command("sair").description).toBe("Leaves the current voice call.");
    expect(command("status").usage).toBe("<online|away|do not disturb>");
    resetLanguageForTests("es");
    expect(commandName(command("ajuda"))).toBe("ayuda");
    expect(commandName(command("dm"))).toBe("dm");
    expect(statusLabel("dnd")).toBe("No molestar");
  });

  it("keeps the Portuguese names in Portuguese", () => {
    expect(commandName(command("sair"))).toBe("sair");
    expect(command("status").usage).toBe("<online|ausente|não perturbe>");
  });

  it("finds a command by its name in any language, whatever the app's language", () => {
    for (const locale of ["pt-BR", "en", "es"] as const) {
      resetLanguageForTests(locale);
      expect(findCommand("sair")?.name).toBe("sair");
      expect(findCommand("leave")?.name).toBe("sair");
      expect(findCommand("salir")?.name).toBe("sair");
      expect(findCommand("help")?.name).toBe("ajuda");
      expect(findCommand("ayuda")?.name).toBe("ajuda");
    }
    expect(matchCommands("invit").map(c => c.name)).toEqual(["invite"]);
  });
});
