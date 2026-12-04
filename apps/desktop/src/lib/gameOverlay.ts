import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import type { VoiceState } from "./voice";
import type { GameOverlayLayout, GameOverlayPrefs, OverlayPoint } from "./gameOverlayPrefs";

/**
 * The overlay over games (src-tauri/src/game_overlay.rs): a transparent
 * window above the game that shows who is in the voice room and who speaks.
 * The main window owns the call and sends the overlay what to show; the
 * overlay sends back where the person moved or hid the widget.
 */

/** Someone in the room, as the overlay shows them. */
export interface OverlayPerson {
  peerId: string;
  userId: string;
  name: string;
  avatar: string | null;
  avatarStill: string | null;
  speaking: boolean;
  muted: boolean;
  deafened: boolean;
  /** Sharing the screen ("AO VIVO"). */
  live: boolean;
  /** Ourselves. */
  me: boolean;
  /** We silenced them for us: their ring blinks red when they speak. */
  silenced: boolean;
}

/** What the overlay draws. */
export interface GameOverlayState {
  room: string;
  people: OverlayPerson[];
  prefs: Pick<GameOverlayPrefs, "layout" | "showUsers" | "avatarSize" | "opacity" | "hidden" | "positions" | "shortcut">;
  /** The overlay takes the mouse: the widget can be moved or hidden. */
  interactive: boolean;
}

/** What the person does on the overlay in the interactive mode. */
export type GameOverlayInput =
  | { type: "move"; layout: GameOverlayLayout; at: OverlayPoint }
  | { type: "layout"; layout: GameOverlayLayout }
  | { type: "hidden"; hidden: boolean }
  /** The widget back where its layout puts it. */
  | { type: "reset" }
  /** "Concluir" or Esc: back to letting clicks through. */
  | { type: "done" };

/** A rectangle of the desktop, in physical pixels. */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The window in the foreground, when it belongs to another app. */
export interface ForegroundApp {
  /** The program's file name, lowercase ("eldenring.exe"). */
  exe: string;
  title: string;
  monitor: ScreenRect;
  /** It covers its monitor without a title bar, as games do. */
  fullscreen: boolean;
}

/** What an overlay shortcut does: the interactive mode, or turning the overlay on or off. */
export type OverlayAction = "interactive" | "toggle";

/** An app with a window open. */
export interface RunningApp {
  exe: string;
  title: string;
}

const STATE = "game-overlay-state";
const READY = "game-overlay-ready";
const INPUT = "game-overlay-input";
const LABEL = "game-overlay";
const MAIN = "main";

/** Whether this page is the game overlay window itself. */
export const isGameOverlayWindow = () => typeof location !== "undefined" && location.hash === "#game-overlay";

/** Who to show from the voice state, in the room's order, with who is `speaking` (peer ids). */
export function overlayPeople(state: VoiceState, speaking: string[]): OverlayPerson[] {
  return state.participants.map(participant => {
    const me = participant.peerId === state.peerId;
    return {
      peerId: participant.peerId,
      userId: participant.user.id,
      name: participant.user.name,
      avatar: participant.user.avatar ?? null,
      avatarStill: participant.user.avatarStill ?? null,
      speaking: speaking.includes(participant.peerId),
      // Our own switches answer at once; the others come from the server.
      muted: me ? state.muted || state.serverMuted : participant.muted,
      deafened: me ? state.deafened : participant.deafened,
      live: me ? state.screen === "live" : participant.screen,
      me,
      silenced: !me && state.voiceVolumes[participant.user.id]?.muted === true,
    };
  });
}

/** A first name for the short labels ("Ana Souza" → "Ana"). */
export function firstName(name: string) {
  return name.trim().split(/\s+/)[0] || name;
}

const platform = (pattern: RegExp) => isTauri() && typeof navigator !== "undefined" && pattern.test(navigator.userAgent);

/**
 * Where the GNOME Shell extension stands, in GNOME on Wayland, where the
 * overlay needs it (src-tauri/src/gnome_shell.rs): `ready` when it runs.
 */
export type GnomeSetup = "ready" | "missing" | "relogin" | "disabled" | "error";

/**
 * How the overlay works in GNOME on Wayland: through XWayland (the default,
 * nothing to install, for the games GNOME runs on XWayland, nearly all of
 * them), or through the app's GNOME Shell extension (also for games that are
 * Wayland windows).
 */
export type GnomeMode = "xwayland" | "extension";

/** What the Linux app says about the overlay; `gnome` only in GNOME on Wayland. */
interface Support {
  supported: boolean;
  gnome: { mode: GnomeMode; setup: GnomeSetup | null } | null;
}

/**
 * Whether the Linux app can show the overlay: in KDE Plasma on Wayland, in
 * GNOME on Wayland with the app's extension, and in X11 sessions with a
 * compositor. The app is asked once (`null` until it answers), and again
 * after the extension is installed or turned on.
 */
let linuxSupport: Support | null = null;
let linuxAsked = false;
const supportListeners = new Set<() => void>();

function setLinuxSupport(support: Support) {
  linuxSupport = support;
  supportListeners.forEach(listener => listener());
}

function askLinux(force = false) {
  if ((linuxAsked && !force) || !platform(/Linux/)) return Promise.resolve();
  linuxAsked = true;
  return invoke<Support>("game_overlay_supported")
    .catch((): Support => ({ supported: false, gnome: null }))
    .then(setLinuxSupport);
}

export const gameOverlay = {
  /** The Windows app shows an overlay over games; the Linux one, where its session allows (see `askLinux`). */
  supported: () => platform(/Windows/) || linuxSupport?.supported === true,
  /** In GNOME on Wayland, how the overlay works; `null` elsewhere. */
  gnomeMode: (): GnomeMode | null => linuxSupport?.gnome?.mode ?? null,
  /** In GNOME on Wayland with the extension, where it stands; `null` elsewhere. */
  gnomeSetup: (): GnomeSetup | null => linuxSupport?.gnome?.setup ?? null,
  /** Picks how the overlay works in GNOME on Wayland; the support follows. */
  setGnomeMode: async (mode: GnomeMode) => {
    setLinuxSupport(await invoke<Support>("game_overlay_gnome_mode", { mode }));
  },
  /** Follows `supported` (the Linux answer arrives later). */
  onSupport: (listener: () => void) => {
    supportListeners.add(listener);
    askLinux();
    return () => { supportListeners.delete(listener); };
  },
  /** Asks the Linux app again (the person may have logged in again with the extension). */
  refreshSupport: () => askLinux(true),
  /** Installs the GNOME Shell extension, or turns it on; the support follows. */
  setupGnome: async (action: "install" | "enable") => {
    try {
      await invoke<GnomeSetup>("game_overlay_setup", { action });
    } finally {
      await askLinux(true);
    }
  },
  show: (monitor: ScreenRect) => invoke<void>("game_overlay_show", { monitor }),
  hide: () => invoke<void>("game_overlay_hide"),
  interactive: (on: boolean) => invoke<void>("game_overlay_interactive", { interactive: on }),
  send: (state: GameOverlayState) => emitTo(LABEL, STATE, state),
  /** In the main window: a new overlay page asks for what to draw. */
  onReady: (callback: () => void) => listen(READY, callback),
  /** In the overlay page: follows what to draw and asks for it once. */
  follow: async (callback: (state: GameOverlayState) => void) => {
    const stop = await listen<GameOverlayState>(STATE, event => callback(event.payload));
    await emit(READY);
    return stop;
  },
  /** In the overlay page: what the person did there, for the main window. */
  input: (input: GameOverlayInput) => emitTo(MAIN, INPUT, input),
  /** In the main window: what the person did on the overlay. */
  onInput: (callback: (input: GameOverlayInput) => void) =>
    listen<GameOverlayInput>(INPUT, event => callback(event.payload)),
  /** Follows the window in the foreground; `null` for none or this app. */
  watch: (callback: (app: ForegroundApp | null) => void) => {
    const channel = new Channel<ForegroundApp | null>();
    channel.onmessage = callback;
    return invoke<void>("game_watch_start", { onEvent: channel });
  },
  unwatch: () => invoke<void>("game_watch_stop"),
  /** Binds the overlay's global shortcuts; each press says what it does. */
  bind: (shortcuts: { interactive: string | null; toggle: string | null }, onPress: (action: OverlayAction) => void) => {
    const channel = new Channel<string>();
    channel.onmessage = action => { if (action === "interactive" || action === "toggle") onPress(action); };
    return invoke<void>("game_overlay_bind", { shortcuts, onEvent: channel });
  },
  /** The apps with a window open, to add one by hand as a game. */
  apps: () => invoke<RunningApp[]>("game_list_apps"),
  unbind: () => invoke<void>("game_overlay_unbind"),
};
