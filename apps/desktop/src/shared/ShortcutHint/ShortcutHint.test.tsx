import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { resetShortcutsForTests, setShortcut } from "@/lib/shortcuts";
import { ShortcutHint } from "./ShortcutHint";

beforeEach(() => {
  localStorage.clear();
  resetShortcutsForTests();
});

describe("ShortcutHint", () => {
  it("shows the action and the first shortcut, and follows changes", () => {
    render(<ShortcutHint command="mute" label="Silenciar microfone"><button aria-label="Silenciar microfone" title="old" /></ShortcutHint>);
    const button = screen.getByRole("button", { name: "Silenciar microfone" });
    const hint = screen.getByRole("tooltip", { hidden: true });
    expect(hint).toHaveTextContent("Silenciar microfoneCtrlD");
    expect(button).toHaveAttribute("aria-describedby", hint.id);
    expect(button).toHaveAttribute("aria-keyshortcuts", "Control+D");
    expect(button).not.toHaveAttribute("title");

    act(() => { setShortcut("mute", 0, "F8"); setShortcut("mute", 1, "Control+Shift+KeyD"); });
    expect(hint).toHaveTextContent("Silenciar microfoneF8");
    expect(button).toHaveAttribute("aria-keyshortcuts", "F8 Control+Shift+D");
  });
});
