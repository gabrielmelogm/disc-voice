import { describe, expect, it, vi } from "vitest";
import { DEFAULT_POSITIONS, gameOverlayPrefs, setGameOverlayPrefs } from "@/lib/gameOverlayPrefs";
import { applyOverlayInput, overlayGame, runOverlayAction } from "./useGameOverlay";

describe("runOverlayAction", () => {
  it("the switch turns the overlay on or off; the interactive mode needs it open", () => {
    const toggle = vi.fn();
    setGameOverlayPrefs({ enabled: true });
    runOverlayAction("toggle", false, toggle);
    expect(gameOverlayPrefs().enabled).toBe(false);
    runOverlayAction("toggle", false, toggle);
    expect(gameOverlayPrefs().enabled).toBe(true);
    runOverlayAction("interactive", false, toggle);
    expect(toggle).not.toHaveBeenCalled();
    runOverlayAction("interactive", true, toggle);
    expect(toggle).toHaveBeenCalledOnce();
  });
});

describe("layout and reset from the overlay", () => {
  it("go back to the layout's place", () => {
    setGameOverlayPrefs({ positions: { ...DEFAULT_POSITIONS, pill: { x: 0.2, y: 0.8 }, list: { x: 0.6, y: 0.6 } } });
    applyOverlayInput({ type: "layout", layout: "pill" }, vi.fn());
    expect(gameOverlayPrefs().positions.pill).toEqual(DEFAULT_POSITIONS.pill);
    setGameOverlayPrefs({ layout: "list", hidden: true });
    applyOverlayInput({ type: "reset" }, vi.fn());
    expect(gameOverlayPrefs().positions.list).toEqual(DEFAULT_POSITIONS.list);
    expect(gameOverlayPrefs().hidden).toBe(false);
  });
});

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
