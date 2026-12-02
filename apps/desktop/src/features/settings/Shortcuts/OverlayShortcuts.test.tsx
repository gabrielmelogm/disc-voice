import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultBindings, resetShortcutsForTests } from "@/lib/shortcuts";
import { defaultGameOverlayPrefs, gameOverlayPrefs, setGameOverlayPrefs } from "@/lib/gameOverlayPrefs";
import { gameOverlay } from "@/lib/gameOverlay";
import { OverlaySection, Shortcuts, overlayShortcutProblem } from "./Shortcuts";

beforeEach(() => {
  localStorage.clear();
  resetShortcutsForTests();
  setGameOverlayPrefs({ shortcut: defaultGameOverlayPrefs.shortcut, toggleShortcut: defaultGameOverlayPrefs.toggleShortcut });
});
afterEach(() => vi.restoreAllMocks());

const prefs = { shortcut: "Control+Backquote", toggleShortcut: "Control+Shift+Backquote" };

describe("overlayShortcutProblem", () => {
  it("refuses keys of the app, of the other overlay shortcut and of push-to-talk", () => {
    const bindings = defaultBindings();
    expect(overlayShortcutProblem("Alt+KeyO", "toggle", prefs, bindings, null)).toBeNull();
    expect(overlayShortcutProblem("KeyO", "toggle", prefs, bindings, null)).toEqual({ kind: "needsModifier" });
    expect(overlayShortcutProblem("Control+KeyD", "toggle", prefs, bindings, null)).toEqual({ kind: "command", command: "mute" });
    expect(overlayShortcutProblem("Control+Backquote", "toggle", prefs, bindings, null)).toEqual({ kind: "other", other: "interactive" });
    expect(overlayShortcutProblem("Alt+KeyO", "toggle", prefs, bindings, "Alt+KeyO")).toEqual({ kind: "ptt" });
  });
});

describe("OverlaySection", () => {
  it("records the toggle shortcut and refuses a clash", async () => {
    const user = userEvent.setup();
    render(<OverlaySection />);
    expect(screen.getByRole("heading", { name: "Overlay nos jogos" })).toBeInTheDocument();
    const toggle = within(screen.getByText("Ativar ou desativar o overlay").closest("li")!);
    await user.click(toggle.getByRole("button", { name: /Trocar o atalho Ctrl \+ Shift \+ ` de Ativar ou desativar o overlay/ }));
    await user.keyboard("{Alt>}o{/Alt}");
    expect(gameOverlayPrefs().toggleShortcut).toBe("Alt+KeyO");

    await user.click(toggle.getByRole("button", { name: /Trocar o atalho Alt \+ O/ }));
    await user.keyboard("{Control>}d{/Control}");
    expect(gameOverlayPrefs().toggleShortcut).toBe("Alt+KeyO");
    expect(toggle.getByRole("alert")).toHaveTextContent("Ctrl + D já é usado em Silenciar / ativar microfone");

    await user.click(toggle.getByRole("button", { name: "Restaurar o atalho padrão de Ativar ou desativar o overlay" }));
    expect(gameOverlayPrefs().toggleShortcut).toBe("Control+Shift+Backquote");
  });

  it("shows in the Shortcuts page only where the overlay exists", () => {
    vi.spyOn(gameOverlay, "supported").mockReturnValue(false);
    const { unmount } = render(<Shortcuts />);
    expect(screen.queryByRole("heading", { name: "Overlay nos jogos" })).not.toBeInTheDocument();
    unmount();
    vi.spyOn(gameOverlay, "supported").mockReturnValue(true);
    render(<Shortcuts />);
    expect(screen.getByRole("heading", { name: "Overlay nos jogos" })).toBeInTheDocument();
  });
});
