import { describe, expect, it, vi } from "vitest";
import { gameOverlayPrefs, setGameOverlayPrefs } from "@/lib/gameOverlayPrefs";
import { applyOverlayInput, overlayGame } from "./useGameOverlay";

const app = { exe: "game.exe", title: "Game", fullscreen: true, monitor: { x: 0, y: 0, width: 1920, height: 1080 } };

describe("overlayGame", () => {
  it("shows over known games that are on", () => {
    expect(overlayGame(app, { "game.exe": { name: "Game", enabled: true } })).toBe(true);
    expect(overlayGame(app, { "game.exe": { name: "Game", enabled: false } })).toBe(false);
    expect(overlayGame(app, {})).toBe(false);
    expect(overlayGame(null, { "game.exe": { name: "Game", enabled: true } })).toBe(false);
  });
});

describe("applyOverlayInput", () => {
  it("saves what the person does on the overlay", () => {
    const stop = vi.fn();
    applyOverlayInput({ type: "move", layout: "avatars", at: { x: 0.2, y: 0.6 } }, stop);
    expect(gameOverlayPrefs().positions.avatars).toEqual({ x: 0.2, y: 0.6 });
    applyOverlayInput({ type: "layout", layout: "pill" }, stop);
    expect(gameOverlayPrefs().layout).toBe("pill");
    applyOverlayInput({ type: "hidden", hidden: true }, stop);
    expect(gameOverlayPrefs().hidden).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    applyOverlayInput({ type: "done" }, stop);
    expect(stop).toHaveBeenCalledOnce();
    setGameOverlayPrefs({ hidden: false, layout: "list" });
  });
});
