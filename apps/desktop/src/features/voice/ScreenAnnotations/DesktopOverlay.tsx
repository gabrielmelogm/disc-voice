import { useEffect, useRef, useState } from "react";
import type { ScreenInfo, VoiceParticipant } from "@noxxie/shared";
import { pointerColor, type ScreenAnnotations } from "@/lib/annotations";
import { desktopOverlay, overlayTarget, type OverlayState } from "@/lib/desktopOverlay";
import { Cursor, Drawings } from "./ScreenAnnotations";
import styles from "./ScreenAnnotations.module.css";

const EMPTY: OverlayState = { strokes: [], cursors: [], names: {} };

/**
 * The page of the window over the shared monitor: only the drawings and the
 * pointers, on a transparent background, from what the main window sends.
 */
export function DesktopOverlay() {
  const [state, setState] = useState<OverlayState>(EMPTY);
  useEffect(() => {
    document.documentElement.classList.add("overlay-window");
    let stop: (() => void) | undefined;
    let gone = false;
    void desktopOverlay.follow(setState).then(unlisten => { if (gone) unlisten(); else stop = unlisten; });
    return () => { gone = true; stop?.(); };
  }, []);
  return <div className={styles.desktop} aria-hidden>
    <Drawings strokes={state.strokes} nameOf={userId => state.names[userId]} />
    {state.cursors.map(cursor => <Cursor key={cursor.peerId} pointer={{ peerId: cursor.peerId, userId: "", at: cursor.at, seen: 0 }}
      name={cursor.name} color={cursor.color} />)}
  </div>;
}

/** What the overlay draws for our screen, `peerId`, from the call's annotations. */
export function overlayState(store: ScreenAnnotations, peerId: string, participants: VoiceParticipant[]): OverlayState {
  const snapshot = store.getSnapshot();
  const names: Record<string, string> = {};
  for (const p of participants) names[p.user.id] = p.user.name;
  return {
    strokes: snapshot.boards[peerId] ?? [],
    cursors: Object.values(snapshot.pointers[peerId] ?? {}).map(pointer => ({
      peerId: pointer.peerId, name: names[pointer.userId] ?? "", color: pointerColor(pointer.userId), at: pointer.at,
    })),
    names,
  };
}

/**
 * While we share a whole monitor in a call, keeps the overlay open over it
 * and up to date with the pointers and strokes on our screen.
 */
export function useDesktopOverlay(store: ScreenAnnotations, peerId: string, screenInfo: ScreenInfo | null, sharing: boolean, participants: VoiceParticipant[]) {
  const target = sharing ? overlayTarget(screenInfo) : undefined;
  const key = target === undefined ? null : target ? `${target.x},${target.y},${target.width},${target.height}` : "any";
  const latest = useRef({ peerId, participants });
  latest.current = { peerId, participants };

  useEffect(() => {
    if (!key || !desktopOverlay.supported()) return;
    const [x, y, width, height] = key.split(",").map(Number);
    const target = key === "any" ? null : { x, y, width, height };
    let frame = 0;
    const send = () => {
      frame = 0;
      void desktopOverlay.send(overlayState(store, latest.current.peerId, latest.current.participants)).catch(() => {});
    };
    // At most once a frame, however fast the pointers move.
    const schedule = () => { if (!frame) frame = requestAnimationFrame(send); };
    const offStore = store.subscribe(schedule);
    let offReady: (() => void) | undefined;
    let gone = false;
    void desktopOverlay.onReady(schedule).then(unlisten => { if (gone) unlisten(); else offReady = unlisten; });
    void desktopOverlay.show(target).catch(error => console.warn("Não foi possível desenhar sobre a tela:", error));
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      offStore();
      offReady?.();
      void desktopOverlay.hide().catch(() => {});
    };
  }, [key, store]);
}
