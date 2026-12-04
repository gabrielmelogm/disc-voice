import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { SpeakingSource, VoiceState } from "@/lib/voice";
import { gameOverlay, overlayPeople, type ForegroundApp, type GameOverlayInput, type GameOverlayState, type OverlayAction } from "@/lib/gameOverlay";
import {
  chooseLayout, rememberGame, resetOverlayPosition, setGameOverlayPrefs, useGameOverlayPrefs, type GameOverlayPrefs,
} from "@/lib/gameOverlayPrefs";

/** Why an overlay shortcut isn't bound, for the settings: a clash with push-to-talk, or the system refused it. */
export type ShortcutProblem = "conflict" | "failed" | null;
export type ShortcutProblems = Record<OverlayAction, ShortcutProblem>;
const NO_PROBLEMS: ShortcutProblems = { interactive: null, toggle: null };
let shortcutProblems = NO_PROBLEMS;
const problemListeners = new Set<() => void>();
function setShortcutProblems(next: ShortcutProblems) {
  if (next.interactive === shortcutProblems.interactive && next.toggle === shortcutProblems.toggle) return;
  shortcutProblems = next;
  problemListeners.forEach(listener => listener());
}
export function useOverlayShortcutProblems() {
  return useSyncExternalStore(listener => {
    problemListeners.add(listener);
    return () => { problemListeners.delete(listener); };
  }, () => shortcutProblems);
}

/** Whether this app shows the overlay over games; on Linux the answer comes after the first render. */
export function useGameOverlaySupported() {
  return useSyncExternalStore(gameOverlay.onSupport, gameOverlay.supported);
}

/** In GNOME on Wayland with the extension, where it stands; `null` elsewhere. */
export function useGnomeOverlaySetup() {
  return useSyncExternalStore(gameOverlay.onSupport, gameOverlay.gnomeSetup);
}

/** In GNOME on Wayland, how the overlay works; `null` elsewhere. */
export function useGnomeOverlayMode() {
  return useSyncExternalStore(gameOverlay.onSupport, gameOverlay.gnomeMode);
}

/** What a press of an overlay shortcut does: the interactive mode only over a game, the switch always. */
export function runOverlayAction(action: OverlayAction, open: boolean, toggleInteractive: () => void) {
  if (action === "toggle") setGameOverlayPrefs(prefs => ({ enabled: !prefs.enabled }));
  else if (open) toggleInteractive();
}

/** Whether the overlay should show over `app`: a game the person didn't turn off. */
export function overlayGame(app: ForegroundApp | null, games: GameOverlayPrefs["games"]) {
  return app !== null && games[app.exe]?.enabled === true;
}

/** Applies what the person did on the overlay to the saved preferences. */
export function applyOverlayInput(input: GameOverlayInput, stopInteractive: () => void) {
  switch (input.type) {
    case "move":
      setGameOverlayPrefs(prefs => ({ positions: { ...prefs.positions, [input.layout]: input.at } }));
      break;
    case "layout":
      chooseLayout(input.layout);
      break;
    case "hidden":
      setGameOverlayPrefs({ hidden: input.hidden });
      break;
    case "reset":
      resetOverlayPosition();
      break;
    case "done":
      stopInteractive();
      break;
  }
}

/**
 * The overlay over games, from the main window: while in a voice room it
 * follows the window in the foreground, opens the overlay over a game the
 * person didn't turn off, keeps it fed with who is in the room and who
 * speaks, and binds the shortcut of the interactive mode.
 */
const idle = () => () => {};
const NOBODY: string[] = [];
const nobody = () => NOBODY;

/**
 * [`useGameOverlay`] in a component of its own, which draws nothing: who
 * speaks changes often, and re-renders only this one.
 */
export function GameOverlayHost({ state, voice }: { state: VoiceState; voice: SpeakingSource }) {
  useGameOverlay(state, voice);
  return null;
}

export function useGameOverlay(state: VoiceState, voice: SpeakingSource) {
  const [prefs] = useGameOverlayPrefs();
  const supported = useGameOverlaySupported();
  const inRoom = state.channel !== null && state.status !== "idle";
  const active = supported && prefs.enabled && inRoom;
  const [foreground, setForeground] = useState<ForegroundApp | null>(null);
  const [open, setOpen] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;

  // Which window is in the foreground, only while it matters.
  useEffect(() => {
    if (!active) return;
    void gameOverlay.watch(app => {
      setForeground(app);
      if (app?.fullscreen) rememberGame(app.exe, app.title);
    }).catch(error => console.warn("Não foi possível acompanhar o jogo em primeiro plano:", error));
    return () => {
      void gameOverlay.unwatch().catch(() => {});
      setForeground(null);
    };
  }, [active]);

  const game = active && overlayGame(foreground, prefs.games) ? foreground : null;
  const monitorKey = game ? JSON.stringify(game.monitor) : null;

  // The window over the game's monitor, while that game is in front.
  useEffect(() => {
    if (!monitorKey) return;
    let gone = false;
    void gameOverlay.show(JSON.parse(monitorKey) as ForegroundApp["monitor"])
      .then(() => { if (!gone) setOpen(true); })
      .catch(error => console.warn("Não foi possível abrir o overlay do jogo:", error));
    return () => { gone = true; };
  }, [monitorKey]);

  useEffect(() => {
    if (monitorKey) return;
    setOpen(false);
    setInteractive(false);
    void gameOverlay.hide().catch(() => {});
  }, [monitorKey]);

  // The overlay's shortcuts, while in a room, even with the overlay off: one
  // of them turns it back on. Not one push-to-talk already uses.
  const pttShortcut = state.input.mode === "ptt" ? state.input.shortcut : null;
  const bound = supported && inRoom;
  useEffect(() => {
    if (!bound) { setShortcutProblems(NO_PROBLEMS); return; }
    const free = (accelerator: string) => accelerator !== pttShortcut;
    const shortcuts = {
      interactive: free(prefs.shortcut) ? prefs.shortcut : null,
      toggle: free(prefs.toggleShortcut) ? prefs.toggleShortcut : null,
    };
    const clash: ShortcutProblems = {
      interactive: shortcuts.interactive ? null : "conflict",
      toggle: shortcuts.toggle ? null : "conflict",
    };
    let gone = false;
    void gameOverlay.bind(shortcuts, action => runOverlayAction(action, openRef.current, () => setInteractive(on => !on)))
      .then(() => { if (!gone) setShortcutProblems(clash); })
      .catch(error => {
        console.warn("Não foi possível registrar os atalhos do overlay:", error);
        if (!gone) setShortcutProblems({ interactive: clash.interactive ?? "failed", toggle: clash.toggle ?? "failed" });
      });
    return () => {
      gone = true;
      void gameOverlay.unbind().catch(() => {});
    };
  }, [bound, prefs.shortcut, prefs.toggleShortcut, pttShortcut]);

  useEffect(() => {
    if (!open) return;
    void gameOverlay.interactive(interactive).catch(() => {});
  }, [open, interactive]);

  // What the overlay draws: sent when it changes. Not once a frame: the main
  // window is in the background while the game runs, and there frames stop.
  // Who speaks, only while the overlay is open to show it.
  const speaking = useSyncExternalStore(open ? voice.subscribeSpeaking : idle, open ? voice.getSpeaking : nobody);
  const overlayState: GameOverlayState = {
    room: state.channel?.name ?? "",
    people: overlayPeople(state, speaking),
    prefs: {
      layout: prefs.layout,
      showUsers: prefs.showUsers,
      avatarSize: prefs.avatarSize,
      opacity: prefs.opacity,
      hidden: prefs.hidden,
      positions: prefs.positions,
      shortcut: prefs.shortcut,
    },
    interactive,
  };
  const serialized = JSON.stringify(overlayState);
  const latest = useRef(serialized);
  latest.current = serialized;

  useEffect(() => {
    if (!open) return;
    void gameOverlay.send(JSON.parse(serialized) as GameOverlayState).catch(() => {});
  }, [open, serialized]);

  // Listening before the window opens: its page asks for what to draw as soon as it loads.
  const wanted = monitorKey !== null;
  useEffect(() => {
    if (!wanted) return;
    const unlisteners: (() => void)[] = [];
    let gone = false;
    const keep = (unlisten: () => void) => { if (gone) unlisten(); else unlisteners.push(unlisten); };
    void gameOverlay.onReady(() => {
      void gameOverlay.send(JSON.parse(latest.current) as GameOverlayState).catch(() => {});
    }).then(keep);
    void gameOverlay.onInput(input => applyOverlayInput(input, () => setInteractive(false))).then(keep);
    return () => {
      gone = true;
      unlisteners.forEach(unlisten => unlisten());
    };
  }, [wanted]);

  // Leaving the workspace (signing out) closes it too.
  useEffect(() => () => {
    if (supported) void gameOverlay.hide().catch(() => {});
  }, [supported]);
}
