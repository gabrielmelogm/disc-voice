import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { VoiceState } from "@/lib/voice";
import { gameOverlay, overlayPeople, type ForegroundApp, type GameOverlayInput, type GameOverlayState } from "@/lib/gameOverlay";
import { rememberGame, setGameOverlayPrefs, useGameOverlayPrefs, type GameOverlayPrefs } from "@/lib/gameOverlayPrefs";

/** Why the overlay's shortcut isn't bound, for the settings: a clash with push-to-talk, or the system refused it. */
export type ShortcutProblem = "conflict" | "failed" | null;
let shortcutProblem: ShortcutProblem = null;
const problemListeners = new Set<() => void>();
function setShortcutProblem(next: ShortcutProblem) {
  if (next === shortcutProblem) return;
  shortcutProblem = next;
  problemListeners.forEach(listener => listener());
}
export function useOverlayShortcutProblem() {
  return useSyncExternalStore(listener => {
    problemListeners.add(listener);
    return () => { problemListeners.delete(listener); };
  }, () => shortcutProblem);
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
      setGameOverlayPrefs({ layout: input.layout });
      break;
    case "hidden":
      setGameOverlayPrefs({ hidden: input.hidden });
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
export function useGameOverlay(state: VoiceState) {
  const [prefs] = useGameOverlayPrefs();
  const supported = gameOverlay.supported();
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

  // The shortcut of the interactive mode, unless push-to-talk already uses it.
  const pttShortcut = state.input.mode === "ptt" ? state.input.shortcut : null;
  useEffect(() => {
    if (!active) { setShortcutProblem(null); return; }
    if (prefs.shortcut === pttShortcut) { setShortcutProblem("conflict"); return; }
    let gone = false;
    void gameOverlay.bind(prefs.shortcut, () => { if (openRef.current) setInteractive(on => !on); })
      .then(() => { if (!gone) setShortcutProblem(null); })
      .catch(error => {
        console.warn("Não foi possível registrar o atalho do overlay:", error);
        if (!gone) setShortcutProblem("failed");
      });
    return () => {
      gone = true;
      void gameOverlay.unbind().catch(() => {});
    };
  }, [active, prefs.shortcut, pttShortcut]);

  useEffect(() => {
    if (!open) return;
    void gameOverlay.interactive(interactive).catch(() => {});
  }, [open, interactive]);

  // What the overlay draws: sent when it changes. Not once a frame: the main
  // window is in the background while the game runs, and there frames stop.
  const overlayState: GameOverlayState = {
    room: state.channel?.name ?? "",
    people: overlayPeople(state),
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
