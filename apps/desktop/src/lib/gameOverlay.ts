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
 * Whether the Linux app can show the overlay: only in KDE Plasma's Wayland
 * session, which the app asks once (`null` until it answers).
 */
let linuxSupport: boolean | null = null;
let linuxAsked = false;
const supportListeners = new Set<() => void>();

function askLinux() {
  if (linuxAsked || !platform(/Linux/)) return;
  linuxAsked = true;
  void invoke<boolean>("game_overlay_supported")
    .catch(() => false)
    .then(supported => {
      linuxSupport = supported;
      supportListeners.forEach(listener => listener());
    });
}

export const gameOverlay = {
  /** The Windows app shows an overlay over games; the Linux one, in KDE Plasma on Wayland. */
  supported: () => platform(/Windows/) || linuxSupport === true,
  /** Follows `supported` (the Linux answer arrives later). */
  onSupport: (listener: () => void) => {
    supportListeners.add(listener);
    askLinux();
    return () => { supportListeners.delete(listener); };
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
