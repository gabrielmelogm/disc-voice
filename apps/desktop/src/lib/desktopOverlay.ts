import { invoke, isTauri } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import type { ScreenInfo, ScreenPoint, ScreenStroke } from "@noxxie/shared";

/**
 * The window over the monitor we share (src-tauri/src/overlay.rs): it draws
 * the call's pointers and strokes on our real screen, so we see them where
 * we work and the people watching see them in the picture too.
 */

/** What the overlay draws: the strokes on our screen and the others' pointers. */
export interface OverlayState {
  strokes: ScreenStroke[];
  cursors: { peerId: string; name: string; color: string; at: ScreenPoint }[];
  /** First names of who drew, by account. */
  names: Record<string, string>;
}

/** Where the shared monitor sits, in logical pixels. */
export interface OverlayTarget {
  x: number;
  y: number;
  width: number;
  height: number;
}

const STATE = "overlay-state";
const READY = "overlay-ready";
const LABEL = "overlay";

/** Whether this page is the overlay window itself. */
export const isOverlayWindow = () => typeof location !== "undefined" && location.hash === "#overlay";

/**
 * Where to draw for a capture: `undefined` for none (a window moves, so
 * nothing is drawn over it), `null` for a monitor the system didn't place
 * (the desktop then picks one), else the monitor shared.
 */
export function overlayTarget(info: ScreenInfo | null): OverlayTarget | null | undefined {
  if (!info || info.source === "window" || info.source === "virtual") return undefined;
  if (!info.position) return null;
  const [x, y] = info.position;
  return { x, y, width: info.width, height: info.height };
}

export const desktopOverlay = {
  /** Whether the app can draw over the screen (the Linux app, for now). */
  supported: () => isTauri() && navigator.userAgent.includes("Linux"),
  /** Opens the overlay over `target`; resolves whether it stays above other windows. */
  show: (target: OverlayTarget | null) => invoke<boolean>("overlay_show", { target }),
  hide: () => invoke<void>("overlay_hide"),
  send: (state: OverlayState) => emitTo(LABEL, STATE, state),
  /** Called when a new overlay page asks for what to draw. */
  onReady: (callback: () => void) => listen(READY, callback),
  /** In the overlay page: follows what to draw and asks for it once. */
  follow: async (callback: (state: OverlayState) => void) => {
    const stop = await listen<OverlayState>(STATE, event => callback(event.payload));
    await emit(READY);
    return stop;
  },
};
