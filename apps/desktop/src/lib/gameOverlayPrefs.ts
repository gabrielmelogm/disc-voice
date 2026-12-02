import { useSyncExternalStore } from "react";

/**
 * How the overlay over games looks and where it shows (saved). The layouts
 * are A (a list with names), B (only avatars, the name while speaking) and C
 * (a pill at the top).
 */
export type GameOverlayLayout = "list" | "avatars" | "pill";
export const OVERLAY_LAYOUTS: GameOverlayLayout[] = ["list", "avatars", "pill"];

/**
 * Where the widget sits, as a fraction of the monitor (0–1): the point it is
 * anchored by, which depends on the layout (`LAYOUT_ANCHORS`).
 */
export interface OverlayPoint {
  x: number;
  y: number;
}

export interface OverlayGame {
  /** The window's title when it was seen, to name it in the settings. */
  name: string;
  enabled: boolean;
}

export interface GameOverlayPrefs {
  enabled: boolean;
  layout: GameOverlayLayout;
  /** Who to show: everyone in the room, or only who speaks. */
  showUsers: "always" | "speaking";
  avatarSize: "small" | "large";
  /** Opacity of the widget, in percent (40–100). */
  opacity: number;
  /** Hidden from the interactive mode, until shown again there. */
  hidden: boolean;
  positions: Record<GameOverlayLayout, OverlayPoint>;
  /** Toggles the interactive mode; an accelerator as `voiceInput` builds them. */
  shortcut: string;
  /** Turns the overlay on or off, from inside the game. */
  toggleShortcut: string;
  /** The games seen, by program file name; a new one starts enabled. */
  games: Record<string, OverlayGame>;
}

const KEY = "noxxie.gameOverlay";
export const MIN_OPACITY = 40;
/** Games kept in the list; the oldest go first. */
export const MAX_GAMES = 50;
const MAX_NAME = 128;

/**
 * The references put A at the top left, B at the left middle and C at the
 * top center: A is anchored by its top left corner, B by the middle of its
 * left side, C by the middle of its top side.
 */
export const LAYOUT_ANCHORS: Record<GameOverlayLayout, "topLeft" | "left" | "top"> = { list: "topLeft", avatars: "left", pill: "top" };
export const DEFAULT_POSITIONS: Record<GameOverlayLayout, OverlayPoint> = {
  list: { x: 0.01, y: 0.015 },
  avatars: { x: 0.008, y: 0.5 },
  pill: { x: 0.5, y: 0.015 },
};
/** B's default before it was anchored by its middle: saved positions near it are moved. */
const OLD_AVATARS_Y = 0.4;

export const isDefaultPosition = (layout: GameOverlayLayout, at: OverlayPoint) =>
  Math.abs(at.x - DEFAULT_POSITIONS[layout].x) < 0.001 && Math.abs(at.y - DEFAULT_POSITIONS[layout].y) < 0.001;

export const defaultGameOverlayPrefs: GameOverlayPrefs = {
  enabled: true,
  layout: "list",
  showUsers: "always",
  avatarSize: "small",
  opacity: 100,
  hidden: false,
  positions: DEFAULT_POSITIONS,
  shortcut: "Control+Backquote",
  toggleShortcut: "Control+Shift+Backquote",
  games: {},
};

const accelerator = (value: unknown, fallback: string) =>
  typeof value === "string" && value.length > 0 && value.length <= 64 ? value : fallback;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function point(value: unknown, fallback: OverlayPoint): OverlayPoint {
  if (!value || typeof value !== "object") return fallback;
  const { x, y } = value as Record<string, unknown>;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
    ? { x: clamp(x, 0, 1), y: clamp(y, 0, 1) }
    : fallback;
}

function games(value: unknown): Record<string, OverlayGame> {
  if (!value || typeof value !== "object") return {};
  const result: Record<string, OverlayGame> = {};
  for (const [exe, game] of Object.entries(value as Record<string, unknown>).slice(-MAX_GAMES)) {
    if (!game || typeof game !== "object") continue;
    const { name, enabled } = game as Record<string, unknown>;
    if (typeof name === "string" && typeof enabled === "boolean") result[exe] = { name: name.slice(0, MAX_NAME), enabled };
  }
  return result;
}

/** The saved preferences, each value checked, the defaults for what is missing. */
export function parseGameOverlayPrefs(raw: string | null): GameOverlayPrefs {
  const d = defaultGameOverlayPrefs;
  let saved: Record<string, unknown>;
  try {
    const value = JSON.parse(raw || "{}") as unknown;
    saved = value && typeof value === "object" ? value as Record<string, unknown> : {};
  } catch { return { ...d }; }
  const positions = (saved.positions ?? {}) as Record<string, unknown>;
  const avatars = point(positions.avatars, d.positions.avatars);
  return {
    enabled: typeof saved.enabled === "boolean" ? saved.enabled : d.enabled,
    layout: OVERLAY_LAYOUTS.includes(saved.layout as GameOverlayLayout) ? saved.layout as GameOverlayLayout : d.layout,
    showUsers: saved.showUsers === "speaking" ? "speaking" : "always",
    avatarSize: saved.avatarSize === "large" ? "large" : "small",
    opacity: typeof saved.opacity === "number" && Number.isFinite(saved.opacity) ? clamp(Math.round(saved.opacity), MIN_OPACITY, 100) : d.opacity,
    hidden: typeof saved.hidden === "boolean" ? saved.hidden : d.hidden,
    positions: {
      list: point(positions.list, d.positions.list),
      // Left at the old default (anchored by its top): to the new one, centered.
      avatars: Math.abs(avatars.y - OLD_AVATARS_Y) < 0.001 ? d.positions.avatars : avatars,
      pill: point(positions.pill, d.positions.pill),
    },
    shortcut: accelerator(saved.shortcut, d.shortcut),
    toggleShortcut: accelerator(saved.toggleShortcut, d.toggleShortcut),
    games: games(saved.games),
  };
}

const listeners = new Set<() => void>();

function read() {
  try { return parseGameOverlayPrefs(localStorage.getItem(KEY)); } catch { return { ...defaultGameOverlayPrefs }; }
}

let current = read();

export function gameOverlayPrefs() {
  return current;
}

export function setGameOverlayPrefs(change: Partial<GameOverlayPrefs> | ((prefs: GameOverlayPrefs) => Partial<GameOverlayPrefs>)) {
  const patch = typeof change === "function" ? change(current) : change;
  if (Object.keys(patch).length === 0) return;
  current = { ...current, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* Kept for this session only. */ }
  listeners.forEach(listener => listener());
}

/** Remembers a game seen in the foreground (enabled), or refreshes its name. */
export function rememberGame(exe: string, title: string) {
  const name = (title.trim() || exe).slice(0, MAX_NAME);
  setGameOverlayPrefs(prefs => {
    const known = prefs.games[exe];
    if (known && known.name === name) return {};
    const rest = Object.entries(prefs.games).filter(([key]) => key !== exe).slice(-(MAX_GAMES - 1));
    return { games: { ...Object.fromEntries(rest), [exe]: { name, enabled: known?.enabled ?? true } } };
  });
}

/** Adds a game by hand, enabled (an app the person picked from the open ones). */
export function addGame(exe: string, title: string) {
  const name = (title.trim() || exe).slice(0, MAX_NAME);
  setGameOverlayPrefs(prefs => {
    const rest = Object.entries(prefs.games).filter(([key]) => key !== exe).slice(-(MAX_GAMES - 1));
    return { games: { ...Object.fromEntries(rest), [exe]: { name, enabled: true } } };
  });
}

/** Picks a layout, with the widget where that layout belongs. */
export function chooseLayout(layout: GameOverlayLayout) {
  setGameOverlayPrefs(prefs => ({ layout, positions: { ...prefs.positions, [layout]: DEFAULT_POSITIONS[layout] } }));
}

/** Puts the widget of the current layout back in its place, and shows it. */
export function resetOverlayPosition() {
  setGameOverlayPrefs(prefs => ({ hidden: false, positions: { ...prefs.positions, [prefs.layout]: DEFAULT_POSITIONS[prefs.layout] } }));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useGameOverlayPrefs() {
  const value = useSyncExternalStore(subscribe, () => current);
  return [value, setGameOverlayPrefs] as const;
}
