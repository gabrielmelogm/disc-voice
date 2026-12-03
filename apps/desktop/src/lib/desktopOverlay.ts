import { invoke, isTauri } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import type { DrawColor, DrawTool, ScreenInfo, ScreenPoint, ScreenStroke } from "@noxxie/shared";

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
  /** We draw on our own screen: the overlay takes the mouse and shows the tools. */
  drawing: boolean;
}

/**
 * The shared source: where it sits, when the system says (Linux, logical
 * pixels), and its size (Windows matches the monitor by it).
 */
export interface OverlayTarget {
  x: number | null;
  y: number | null;
  width: number;
  height: number;
}

const STATE = "overlay-state";
const READY = "overlay-ready";
const INPUT = "overlay-input";
const LABEL = "overlay";
const MAIN = "main";

/** Whether this page is the overlay window itself. */
export const isOverlayWindow = () => typeof location !== "undefined" && location.hash === "#overlay";

/**
 * Where to draw for a capture: `undefined` for nothing (a window moves, so
 * nothing is drawn over it), else the source, for the app to find its monitor.
 */
export function overlayTarget(info: ScreenInfo | null): OverlayTarget | undefined {
  if (!info || info.source === "window" || info.source === "virtual") return undefined;
  return { x: info.position?.[0] ?? null, y: info.position?.[1] ?? null, width: info.width, height: info.height };
}

export const desktopOverlay = {
  /** Whether the app can draw over the screen (the Linux and Windows apps). */
  supported: () => isTauri() && /Linux|Windows/.test(navigator.userAgent),
  /**
   * Opens the overlay over `target`'s monitor; resolves whether it is shown
   * above other windows (false on Windows for a window, not a monitor).
   */
  show: (target: OverlayTarget) => invoke<boolean>("overlay_show", { target }),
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
  /** Lets the overlay take the mouse (we draw on our own screen) or lets clicks through. */
  interactive: (on: boolean) => invoke<void>("overlay_interactive", { interactive: on }),
  /** In the overlay page: what we drew or picked there, for the main window. */
  input: (input: OverlayInput) => emitTo(MAIN, INPUT, input),
  /** In the main window: what we drew or picked on the overlay. */
  onInput: (callback: (input: OverlayInput) => void) => listen<OverlayInput>(INPUT, event => callback(event.payload)),
};

/** Shortest time between two states sent to the overlay, in ms (about a frame). */
export const OVERLAY_EVERY_MS = 16;

/**
 * Calls `send` soon after `schedule()`, once for a burst of changes and at
 * most once every `every` ms.
 *
 * Not on animation frames: while we share, the main window is usually
 * minimized, behind the shared app or in the tray, where its frames stop
 * (and a hidden page's timers run once a second), and the overlay would
 * show nothing of what the others point at or draw. The first change after
 * a pause goes out right away, in a microtask; one within `every` ms of the
 * last waits for a timer, or for the next change after that time.
 */
export function overlaySender(send: () => void, every = OVERLAY_EVERY_MS) {
  let last = -Infinity;
  let queued = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (stopped) return;
    last = Date.now();
    send();
  };
  return {
    schedule: () => {
      if (queued || stopped) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (stopped) return;
        const wait = last + every - Date.now();
        if (wait <= 0) flush();
        else timer ??= setTimeout(flush, wait);
      });
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/** What we do on the overlay while drawing on our own screen. */
export type OverlayInput =
  | { type: "start"; at: ScreenPoint; tool: DrawTool; color: DrawColor }
  | { type: "move"; points: ScreenPoint[] }
  | { type: "end" }
  | { type: "undo" }
  | { type: "clear" }
  /** "Concluir": back to letting clicks through. */
  | { type: "done" };

/**
 * Drawing on our own screen: whether the overlay is up over it (`open`) and
 * whether we draw there now (`drawing`). The call screen turns it on when we
 * draw on our screen; the overlay's "Concluir" turns it off.
 */
export interface DesktopDrawing {
  open: boolean;
  drawing: boolean;
}

let drawingState: DesktopDrawing = { open: false, drawing: false };
const drawingListeners = new Set<() => void>();
export const desktopDrawing = {
  get: () => drawingState,
  subscribe: (listener: () => void) => {
    drawingListeners.add(listener);
    return () => { drawingListeners.delete(listener); };
  },
  set: (next: Partial<DesktopDrawing>) => {
    const merged = { ...drawingState, ...next };
    // Nobody draws on an overlay that isn't there.
    if (!merged.open) merged.drawing = false;
    if (merged.open === drawingState.open && merged.drawing === drawingState.drawing) return;
    drawingState = merged;
    drawingListeners.forEach(listener => listener());
  },
};
