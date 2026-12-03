import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { DrawColor, DrawTool, ScreenInfo, ScreenPoint, VoiceParticipant } from "@noxxie/shared";
import { pointerColor, toPoint, type ScreenAnnotations } from "@/lib/annotations";
import { desktopDrawing, desktopOverlay, overlaySender, overlayTarget, type OverlayInput, type OverlayState, type OverlayTarget } from "@/lib/desktopOverlay";
import { Cursor, Drawings, DrawToolbar } from "./ScreenAnnotations";
import styles from "./ScreenAnnotations.module.css";

const EMPTY: OverlayState = { strokes: [], cursors: [], names: {}, drawing: false };

/** Where the pointer is on the overlay, which covers the shared monitor. */
const pointAt = (event: { clientX: number; clientY: number }): ScreenPoint =>
  toPoint(event.clientX / window.innerWidth, event.clientY / window.innerHeight);

/**
 * The page of the window over the shared monitor: the drawings and the
 * pointers on a transparent background, from what the main window sends.
 * While we draw on our own screen it takes the mouse and shows the drawing
 * tools; what we draw goes back to the main window, which sends it to the call.
 */
export function DesktopOverlay() {
  const [state, setState] = useState<OverlayState>(EMPTY);
  // Each update repaints the whole window: WebKitGTK only repaints what
  // changed, and on a transparent window the rest is lost, cutting the
  // drawings down to the latest stroke.
  const [paint, setPaint] = useState(0);
  const [pen, setPen] = useState<DrawTool>("pen");
  const [color, setColor] = useState<DrawColor>("red");
  const stroke = useRef<{ pending: ScreenPoint[]; frame: number } | null>(null);

  useEffect(() => {
    document.documentElement.classList.add("overlay-window");
    let stop: (() => void) | undefined;
    let gone = false;
    const follow = (next: OverlayState) => { setState(next); setPaint(count => count + 1); };
    void desktopOverlay.follow(follow).then(unlisten => { if (gone) unlisten(); else stop = unlisten; });
    // The same for what the page changes by itself: hovering, pressing or
    // focusing a tool repaints just that button and wiped the drawings and
    // the rest of the toolbar.
    const repaint = () => setPaint(count => count + 1);
    const events = ["pointerover", "pointerout", "pointerdown", "pointerup", "focusin", "focusout"] as const;
    events.forEach(type => document.addEventListener(type, repaint, true));
    return () => {
      gone = true;
      stop?.();
      events.forEach(type => document.removeEventListener(type, repaint, true));
    };
  }, []);

  const send = (input: OverlayInput) => void desktopOverlay.input(input).catch(() => {});
  // Points go to the main window at most once a frame.
  const flush = () => {
    const current = stroke.current;
    if (!current) return;
    current.frame = 0;
    if (current.pending.length) send({ type: "move", points: current.pending.splice(0) });
  };
  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Not every pointer can be captured. */ }
    stroke.current = { pending: [], frame: 0 };
    send({ type: "start", at: pointAt(event), tool: pen, color });
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = stroke.current;
    if (!current) return;
    const events = "getCoalescedEvents" in event.nativeEvent ? event.nativeEvent.getCoalescedEvents() : [];
    for (const e of events.length ? events : [event]) current.pending.push(pointAt(e));
    if (!current.frame) current.frame = requestAnimationFrame(flush);
  };
  const up = () => {
    const current = stroke.current;
    if (!current) return;
    cancelAnimationFrame(current.frame);
    flush();
    stroke.current = null;
    send({ type: "end" });
  };

  return <>
    <div key={paint} className={styles.desktop} aria-hidden>
      <Drawings strokes={state.strokes} nameOf={userId => state.names[userId]} />
      {state.cursors.map(cursor => <Cursor key={cursor.peerId} pointer={{ peerId: cursor.peerId, userId: "", at: cursor.at, seen: 0 }}
        name={cursor.name} color={cursor.color} />)}
    </div>
    {state.drawing && <>
      <div className={styles.desktopSurface} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      <div className={styles.desktopTools}>
        <DrawToolbar pen={pen} color={color} mine onPen={setPen} onColor={setColor}
          onUndo={() => send({ type: "undo" })} onClear={() => send({ type: "clear" })} onDone={() => send({ type: "done" })} />
      </div>
    </>}
  </>;
}

/** What the overlay draws for our screen, `peerId`, from the call's annotations. */
export function overlayState(store: ScreenAnnotations, peerId: string, participants: VoiceParticipant[], drawing = false): OverlayState {
  const snapshot = store.getSnapshot();
  const names: Record<string, string> = {};
  for (const p of participants) names[p.user.id] = p.user.name;
  return {
    strokes: snapshot.boards[peerId] ?? [],
    cursors: Object.values(snapshot.pointers[peerId] ?? {}).map(pointer => ({
      peerId: pointer.peerId, name: names[pointer.userId] ?? "", color: pointerColor(pointer.userId), at: pointer.at,
    })),
    names,
    drawing,
  };
}

/** Applies what we did on the overlay to our screen's drawings in the call. */
export function applyOverlayInput(store: ScreenAnnotations, peerId: string, input: OverlayInput) {
  switch (input.type) {
    case "start": store.startStroke(peerId, input.tool, input.color, input.at); break;
    case "move": for (const point of input.points) store.extendStroke(point); break;
    case "end": store.endStroke(); break;
    case "undo": store.undo(peerId); break;
    // On our own screen the trash erases everyone's, as in the app.
    case "clear": store.clearAll(peerId); break;
    case "done": store.endStroke(); desktopDrawing.set({ drawing: false }); break;
  }
}

/**
 * While we share a whole monitor in a call, keeps the overlay open over it
 * and up to date with the pointers and strokes on our screen, and lets us
 * draw there when the call screen asks (`desktopDrawing`).
 */
export function useDesktopOverlay(store: ScreenAnnotations, peerId: string, screenInfo: ScreenInfo | null, sharing: boolean, participants: VoiceParticipant[]) {
  const target = sharing ? overlayTarget(screenInfo) : undefined;
  const key = target ? JSON.stringify(target) : null;
  const latest = useRef({ peerId, participants });
  latest.current = { peerId, participants };

  useEffect(() => {
    if (!key || !desktopOverlay.supported()) return;
    const target = JSON.parse(key) as OverlayTarget;
    let gone = false;
    let interactive = false;
    // About once a frame at most, however fast the pointers move, but not on
    // animation frames: they stop while this window is minimized or hidden,
    // which is how it usually is while we share (see `overlaySender`).
    const sender = overlaySender(() => {
      const { peerId, participants } = latest.current;
      void desktopOverlay.send(overlayState(store, peerId, participants, desktopDrawing.get().drawing)).catch(() => {});
    });
    const schedule = sender.schedule;
    const offStore = store.subscribe(schedule);
    const offDrawing = desktopDrawing.subscribe(() => {
      const { drawing } = desktopDrawing.get();
      if (drawing !== interactive) {
        interactive = drawing;
        void desktopOverlay.interactive(drawing).catch(() => {});
      }
      schedule();
    });
    const unlisteners: (() => void)[] = [];
    const keep = (unlisten: () => void) => { if (gone) unlisten(); else unlisteners.push(unlisten); };
    void desktopOverlay.onReady(schedule).then(keep);
    void desktopOverlay.onInput(input => applyOverlayInput(store, latest.current.peerId, input)).then(keep);
    void desktopOverlay.show(target)
      .then(shown => { if (!gone) desktopDrawing.set({ open: shown }); })
      .catch(error => console.warn("Não foi possível desenhar sobre a tela:", error));
    return () => {
      gone = true;
      sender.stop();
      offStore();
      offDrawing();
      unlisteners.forEach(unlisten => unlisten());
      desktopDrawing.set({ open: false });
      void desktopOverlay.hide().catch(() => {});
    };
  }, [key, store]);
}
