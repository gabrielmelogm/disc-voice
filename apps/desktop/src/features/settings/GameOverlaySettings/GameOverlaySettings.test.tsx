import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { gameOverlay } from "@/lib/gameOverlay";
import { gameOverlayPrefs, setGameOverlayPrefs } from "@/lib/gameOverlayPrefs";
import { GameOverlaySettings, GnomeModePicker, GnomeSetupCard } from "./GameOverlaySettings";

afterEach(() => {
  setGameOverlayPrefs({ games: {} });
  vi.restoreAllMocks();
});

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

  it("installs the GNOME extension when it is missing", async () => {
    const setup = vi.spyOn(gameOverlay, "setupGnome").mockResolvedValue();
    render(<GnomeSetupCard setup="missing" />);
    fireEvent.click(screen.getByRole("button", { name: "Instalar extensão" }));
    expect(setup).toHaveBeenCalledWith("install");
    await waitFor(() => expect(screen.getByRole("button", { name: "Instalar extensão" })).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("asks to log in again, and only checks again until then", () => {
    const refresh = vi.spyOn(gameOverlay, "refreshSupport").mockResolvedValue();
    render(<GnomeSetupCard setup="relogin" />);
    expect(screen.getByText(/Saia da sessão e entre de novo/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /extensão/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Verificar de novo" }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("turns the extension on, and says when it can't", async () => {
    vi.spyOn(gameOverlay, "setupGnome").mockRejectedValue(new Error("gnome_extension_failed"));
    render(<GnomeSetupCard setup="disabled" />);
    fireEvent.click(screen.getByRole("button", { name: "Ativar extensão" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não deu certo");
  });

  it("picks the extension instead of XWayland in GNOME", () => {
    const setMode = vi.spyOn(gameOverlay, "setGnomeMode").mockResolvedValue();
    render(<GnomeModePicker mode="xwayland" />);
    expect(screen.getByRole("radio", { name: /Padrão/ })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: /Extensão do GNOME/ }));
    expect(setMode).toHaveBeenCalledWith("extension");
  });
});
