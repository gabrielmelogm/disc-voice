import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useT } from "@/i18n";
import { gameOverlayMessages } from "@/locales/gameOverlay";
import { acceleratorLabel } from "@/lib/voiceInput";
import { gameOverlay, type GameOverlayState } from "@/lib/gameOverlay";
import { RotateCcw } from "lucide-react";
import { LAYOUT_ANCHORS, OVERLAY_LAYOUTS, isDefaultPosition, type GameOverlayLayout, type OverlayPoint } from "@/lib/gameOverlayPrefs";
import { VoiceWidget } from "./VoiceWidget";
import styles from "./GameOverlay.module.css";

const LETTERS: Record<GameOverlayLayout, string> = { list: "A", avatars: "B", pill: "C" };
const LAYOUT_KEYS = { list: "layoutList", avatars: "layoutAvatars", pill: "layoutPill" } as const;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The page of the window over the game (`#game-overlay`): the voice widget
 * where the person put it, and, in the interactive mode, a bar to switch the
 * layout, hide the widget or go back to the game.
 */
export function GameOverlay() {
  const [state, setState] = useState<GameOverlayState | null>(null);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let live = true;
    void gameOverlay.follow(setState).then(unlisten => {
      if (live) stop = unlisten;
      else unlisten();
    });
    return () => { live = false; stop?.(); };
  }, []);

  if (!state) return null;
  return <GameOverlayView state={state} send={input => void gameOverlay.input(input)} />;
}

/** What the overlay shows for a state; `send` reports what the person does there. */
export function GameOverlayView({ state, send }: {
  state: GameOverlayState;
  send: (input: Parameters<typeof gameOverlay.input>[0]) => void;
}) {
  const t = useT(gameOverlayMessages);
  const { prefs, interactive } = state;
  const [drag, setDrag] = useState<{ start: OverlayPoint; pointer: OverlayPoint; at: OverlayPoint } | null>(null);
  const anchor = LAYOUT_ANCHORS[prefs.layout];
  const position = drag?.at ?? prefs.positions[prefs.layout];
  const shortcut = acceleratorLabel(prefs.shortcut);

  useEffect(() => {
    if (!interactive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") send({ type: "done" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [interactive, send]);

  // The interactive mode ended mid-drag: drop it.
  useEffect(() => { if (!interactive) setDrag(null); }, [interactive]);

  if (prefs.hidden && !interactive) return null;

  const fraction = (event: ReactPointerEvent) => ({ x: event.clientX / window.innerWidth, y: event.clientY / window.innerHeight });
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!interactive || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ start: position, pointer: fraction(event), at: position });
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const now = fraction(event);
    setDrag({ ...drag, at: { x: clamp(drag.start.x + now.x - drag.pointer.x), y: clamp(drag.start.y + now.y - drag.pointer.y) } });
  };
  const onPointerUp = () => {
    if (!drag) return;
    send({ type: "move", layout: prefs.layout, at: drag.at });
    setDrag(null);
  };

  return <div className={`${styles.root} ${interactive ? styles.interactive : ""}`}>
    <div
      className={`${styles.widget} ${anchor === "topLeft" ? "" : styles[anchor]} ${drag ? styles.dragging : ""} ${prefs.hidden ? styles.hiddenWidget : ""}`}
      style={{ left: `${position.x * 100}%`, top: `${position.y * 100}%`, opacity: prefs.opacity / 100 }}
      title={interactive ? t("dragHint") : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDrag(null)}
    >
      <VoiceWidget people={state.people} room={state.room} layout={prefs.layout} showUsers={prefs.showUsers} avatarSize={prefs.avatarSize} />
    </div>
    {interactive && <>
      {prefs.hidden && <p className={styles.notice}>{t("hiddenNotice", { shortcut })}</p>}
      <div className={styles.bar} role="toolbar" aria-label={t("layout")}>
        {OVERLAY_LAYOUTS.map(layout =>
          <button key={layout} type="button" aria-pressed={prefs.layout === layout} onClick={() => send({ type: "layout", layout })}>
            {LETTERS[layout]} · {t(LAYOUT_KEYS[layout])}
          </button>)}
        <span className={styles.hint}>{t("shortcutHint", { shortcut })}</span>
        <button type="button" onClick={() => send({ type: "hidden", hidden: !prefs.hidden })}>{prefs.hidden ? t("show") : t("hide")}</button>
        {(prefs.hidden || !isDefaultPosition(prefs.layout, position)) &&
          <button type="button" onClick={() => send({ type: "reset" })}><RotateCcw size={14} aria-hidden /> {t("resetPositionShort")}</button>}
        <button type="button" className={styles.primary} onClick={() => send({ type: "done" })}>{t("done")}</button>
      </div>
    </>}
  </div>;
}
