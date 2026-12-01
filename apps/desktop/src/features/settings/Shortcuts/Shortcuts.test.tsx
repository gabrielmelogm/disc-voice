import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { getBindings, resetShortcutsForTests, setShortcut } from "@/lib/shortcuts";
import { RestoreAllShortcuts, Shortcuts } from "./Shortcuts";

beforeEach(() => {
  localStorage.clear();
  resetShortcutsForTests();
});

const row = (name: string) => screen.getByText(name).closest("li")!;

describe("Shortcuts", () => {
  it("lists each command with its shortcut and default", () => {
    render(<Shortcuts />);
    expect(screen.getByRole("heading", { name: "Chamada" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Geral" })).toBeInTheDocument();
    const mute = within(row("Silenciar / ativar microfone"));
    expect(mute.getByText("Padrão: Ctrl + D")).toBeInTheDocument();
    expect(mute.getByRole("button", { name: "Trocar o atalho Ctrl + D de Silenciar / ativar microfone" })).toBeInTheDocument();
    expect(mute.queryByRole("button", { name: /Restaurar/ })).not.toBeInTheDocument();
  });

  it("records a new shortcut, and Esc cancels", async () => {
    const user = userEvent.setup();
    render(<Shortcuts />);
    await user.click(screen.getByRole("button", { name: "Trocar o atalho Ctrl + E de Ligar / desligar câmera" }));
    expect(screen.getByRole("button", { name: "Gravar atalho para Ligar / desligar câmera" })).toHaveFocus();
    expect(screen.getByText("Pressione as teclas…")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(getBindings().camera).toEqual(["Control+KeyE"]);

    await user.click(screen.getByRole("button", { name: "Trocar o atalho Ctrl + E de Ligar / desligar câmera" }));
    await user.keyboard("{Control>}{Shift>}j{/Shift}{/Control}");
    expect(getBindings().camera).toEqual(["Control+Shift+KeyJ"]);
    const camera = within(row("Ligar / desligar câmera"));
    expect(camera.getByRole("button", { name: "Trocar o atalho Ctrl + Shift + J de Ligar / desligar câmera" })).toBeInTheDocument();

    await user.click(camera.getByRole("button", { name: "Restaurar o atalho padrão de Ligar / desligar câmera" }));
    expect(getBindings().camera).toEqual(["Control+KeyE"]);
  });

  it("adds and removes a variant", async () => {
    const user = userEvent.setup();
    render(<Shortcuts />);
    await user.click(screen.getByRole("button", { name: "Adicionar variante para Silenciar / ativar microfone" }));
    await user.keyboard("[F8]");
    expect(getBindings().mute).toEqual(["Control+KeyD", "F8"]);

    await user.click(screen.getByRole("button", { name: "Remover F8 de Silenciar / ativar microfone" }));
    expect(getBindings().mute).toEqual(["Control+KeyD"]);
  });

  it("warns about keys without a modifier and reserved ones", async () => {
    const user = userEvent.setup();
    render(<Shortcuts />);
    await user.click(screen.getByRole("button", { name: "Adicionar variante para Ensurdecer" }));
    await user.keyboard("j");
    expect(screen.getByRole("alert")).toHaveTextContent("J sozinha atrapalha a digitação");

    await user.click(screen.getByRole("button", { name: "Adicionar variante para Ensurdecer" }));
    await user.keyboard("{Control>}c{/Control}");
    expect(screen.getByRole("alert")).toHaveTextContent("Ctrl + C já é usado pelo sistema");
    expect(getBindings().deafen).toEqual(["Control+KeyM"]);
  });

  it("asks before taking a shortcut from another command", async () => {
    const user = userEvent.setup();
    render(<Shortcuts />);
    const screenShare = "Trocar o atalho Ctrl + Shift + S de Compartilhar tela";
    await user.click(screen.getByRole("button", { name: screenShare }));
    await user.keyboard("{Control>}k{/Control}");
    const warning = screen.getByRole("alert");
    expect(warning).toHaveTextContent("já é usado em Buscar. Trocar para este comando?");
    await user.click(within(warning).getByRole("button", { name: "Cancelar" }));
    expect(getBindings().screen).toEqual(["Control+Shift+KeyS"]);
    expect(getBindings().search).toEqual(["Control+KeyK"]);

    await user.click(screen.getByRole("button", { name: screenShare }));
    await user.keyboard("{Control>}k{/Control}");
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Trocar" }));
    expect(getBindings().screen).toEqual(["Control+KeyK"]);
    expect(getBindings().search).toEqual([]);
    expect(within(row("Buscar")).getByRole("button", { name: "Gravar atalho para Buscar" })).toHaveTextContent("Sem atalho");
  });

  it("restores every shortcut", async () => {
    const user = userEvent.setup();
    render(<RestoreAllShortcuts />);
    const button = screen.getByRole("button", { name: "Restaurar todos" });
    expect(button).toBeDisabled();
    act(() => { setShortcut("mute", 1, "F8"); setShortcut("search", 0, "Control+KeyJ"); });
    expect(button).toBeEnabled();
    await user.click(button);
    expect(getBindings().mute).toEqual(["Control+KeyD"]);
    expect(getBindings().search).toEqual(["Control+KeyK"]);
  });
});
