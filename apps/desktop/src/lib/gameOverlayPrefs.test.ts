import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_POSITIONS, MAX_GAMES, addGame, chooseLayout, defaultGameOverlayPrefs, gameOverlayPrefs, parseGameOverlayPrefs, rememberGame,
  resetOverlayPosition, setGameOverlayPrefs,
} from "./gameOverlayPrefs";

describe("positions and shortcuts", () => {
  it("moves B from its old default to the new centered one, and keeps the toggle shortcut", () => {
    const prefs = parseGameOverlayPrefs(JSON.stringify({ positions: { avatars: { x: 0.008, y: 0.4 } }, toggleShortcut: "Alt+KeyO" }));
    expect(prefs.positions.avatars).toEqual(DEFAULT_POSITIONS.avatars);
    expect(prefs.toggleShortcut).toBe("Alt+KeyO");
    expect(parseGameOverlayPrefs(JSON.stringify({ positions: { avatars: { x: 0.2, y: 0.7 } } })).positions.avatars).toEqual({ x: 0.2, y: 0.7 });
    expect(parseGameOverlayPrefs(null).toggleShortcut).toBe("Control+Shift+Backquote");
  });

  it("picking a layout or resetting puts the widget back in its place", () => {
    setGameOverlayPrefs({ layout: "list", positions: { list: { x: 0.5, y: 0.5 }, avatars: { x: 0.3, y: 0.3 }, pill: { x: 0.1, y: 0.9 } }, hidden: true });
    chooseLayout("pill");
    expect(gameOverlayPrefs().layout).toBe("pill");
    expect(gameOverlayPrefs().positions.pill).toEqual(DEFAULT_POSITIONS.pill);
    setGameOverlayPrefs({ layout: "avatars" });
    resetOverlayPosition();
    expect(gameOverlayPrefs().positions.avatars).toEqual(DEFAULT_POSITIONS.avatars);
    expect(gameOverlayPrefs().hidden).toBe(false);
    // The other layouts keep where they were.
    expect(gameOverlayPrefs().positions.list).toEqual({ x: 0.5, y: 0.5 });
  });

  it("adds a game by hand, enabled", () => {
    setGameOverlayPrefs({ games: { "web.exe": { name: "Web", enabled: false } } });
    addGame("web.exe", "Jogo no navegador");
    expect(gameOverlayPrefs().games["web.exe"]).toEqual({ name: "Jogo no navegador", enabled: true });
  });
});

describe("parseGameOverlayPrefs", () => {
  it("uses the defaults for nothing or garbage", () => {
    expect(parseGameOverlayPrefs(null)).toEqual(defaultGameOverlayPrefs);
    expect(parseGameOverlayPrefs("not json")).toEqual(defaultGameOverlayPrefs);
    expect(parseGameOverlayPrefs("[1,2]")).toMatchObject({ layout: "list", shortcut: "Control+Backquote" });
  });

  it("keeps valid values and drops the others", () => {
    const prefs = parseGameOverlayPrefs(JSON.stringify({
      enabled: false, layout: "pill", showUsers: "speaking", avatarSize: "large", opacity: 12, hidden: true,
      positions: { list: { x: 2, y: -1 }, avatars: "here", pill: { x: 0.3, y: 0.2 } },
      shortcut: "",
      games: { "game.exe": { name: "Game", enabled: false }, "bad.exe": { name: 3 } },
    }));
    expect(prefs).toMatchObject({ enabled: false, layout: "pill", showUsers: "speaking", avatarSize: "large", opacity: 40, hidden: true });
    expect(prefs.positions).toEqual({ list: { x: 1, y: 0 }, avatars: DEFAULT_POSITIONS.avatars, pill: { x: 0.3, y: 0.2 } });
    expect(prefs.shortcut).toBe("Control+Backquote");
    expect(prefs.games).toEqual({ "game.exe": { name: "Game", enabled: false } });
    expect(parseGameOverlayPrefs(JSON.stringify({ layout: "grid" })).layout).toBe("list");
  });
});

describe("rememberGame", () => {
  beforeEach(() => setGameOverlayPrefs({ games: {} }));

  it("adds a new game enabled and keeps the choice of a known one", () => {
    rememberGame("game.exe", "  Game  ");
    expect(gameOverlayPrefs().games["game.exe"]).toEqual({ name: "Game", enabled: true });
    setGameOverlayPrefs(prefs => ({ games: { ...prefs.games, "game.exe": { name: "Game", enabled: false } } }));
    rememberGame("game.exe", "Game 2");
    expect(gameOverlayPrefs().games["game.exe"]).toEqual({ name: "Game 2", enabled: false });
    rememberGame("untitled.exe", "");
    expect(gameOverlayPrefs().games["untitled.exe"].name).toBe("untitled.exe");
  });

  it("keeps at most MAX_GAMES, dropping the oldest", () => {
    for (let index = 0; index <= MAX_GAMES; index++) rememberGame(`game${index}.exe`, `Game ${index}`);
    const games = Object.keys(gameOverlayPrefs().games);
    expect(games).toHaveLength(MAX_GAMES);
    expect(games).not.toContain("game0.exe");
    expect(games).toContain(`game${MAX_GAMES}.exe`);
  });

  it("saves the preferences", () => {
    setGameOverlayPrefs({ layout: "avatars" });
    expect(parseGameOverlayPrefs(localStorage.getItem("noxxie.gameOverlay")).layout).toBe("avatars");
  });
});
