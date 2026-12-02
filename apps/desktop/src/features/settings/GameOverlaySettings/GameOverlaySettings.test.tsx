import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { gameOverlay } from "@/lib/gameOverlay";
import { gameOverlayPrefs, setGameOverlayPrefs } from "@/lib/gameOverlayPrefs";
import { GameOverlaySettings } from "./GameOverlaySettings";

afterEach(() => setGameOverlayPrefs({ games: {} }));

describe("GameOverlaySettings", () => {
  it("adds a game by hand among the open apps, leaving out the known ones", async () => {
    setGameOverlayPrefs({ games: { "known.exe": { name: "Known", enabled: true } } });
    vi.spyOn(gameOverlay, "apps").mockResolvedValue([
      { exe: "known.exe", title: "Known" },
      { exe: "browser-game.exe", title: "Jogo no navegador" },
    ]);
    render(<GameOverlaySettings userName="Levi" />);
    fireEvent.click(screen.getByRole("button", { name: "Adicione-o!" }));
    const select = await screen.findByRole("combobox", { name: "App aberto" });
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["Jogo no navegador — browser-game.exe"]);
    expect(select).toHaveValue("browser-game.exe");
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    expect(gameOverlayPrefs().games["browser-game.exe"]).toEqual({ name: "Jogo no navegador", enabled: true });
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("shows the empty card with the add link", () => {
    render(<GameOverlaySettings userName="Levi" />);
    expect(screen.getByText("Nenhum jogo detectado")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Adicione-o!" })).toBeInTheDocument();
  });

  it("sends to the Shortcuts page to change the shortcuts", () => {
    const onShortcuts = vi.fn();
    render(<GameOverlaySettings userName="Levi" onShortcuts={onShortcuts} />);
    fireEvent.click(screen.getByRole("button", { name: "Alterar em Atalhos" }));
    expect(onShortcuts).toHaveBeenCalledOnce();
  });
});
