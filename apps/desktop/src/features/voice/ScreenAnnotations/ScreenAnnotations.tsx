import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Check, ChevronDown, Highlighter, MousePointer2, Pencil, Trash2, Undo2, X } from "lucide-react";
import type { DrawColor, DrawMode, DrawPolicy, DrawTool, ScreenPoint, ScreenStroke, User, VoiceParticipant } from "@noxxie/shared";
import {
  DRAW_COLORS, LIGHT_COLORS, SCALE, policyAllows, pointerColor, toPoint, type AnnotationState, type Pointer, type ScreenAnnotations,
} from "@/lib/annotations";
import { Avatar } from "@/shared/ui";
import { useT } from "@/i18n";
import { common } from "@/locales/common";
import { voice as messages } from "@/locales/voice";
import styles from "./ScreenAnnotations.module.css";

export type AnnotationTool = "point" | "draw";

/** The call's pointers and drawings, re-rendering only where they show. */
export function useAnnotations(store: ScreenAnnotations): AnnotationState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

const COLOR_KEYS = {
  red: "colorRed", lime: "colorLime", blue: "colorBlue", yellow: "colorYellow", white: "colorWhite",
} as const satisfies Record<DrawColor, string>;
const MODE_KEYS = {
  everyone: ["modeEveryone", "modeEveryoneHint"], chosen: ["modeChosen", "modeChosenHint"], onlyMe: ["modeOnlyMe", "modeOnlyMeHint"],
} as const satisfies Record<DrawMode, readonly [string, string]>;

/** Width in CSS pixels, whatever the size of the screen on each app. */
const strokeStyle = (tool: DrawTool) => tool === "marker" ? { width: 18, opacity: 0.35 } : { width: 4, opacity: 1 };

export function strokePath(points: ScreenPoint[]) {
  if (!points.length) return "";
  const [first, ...rest] = points;
  // A single point still draws a dot, thanks to the round caps.
  return `M${first[0]} ${first[1]}` + (rest.length ? rest.map(([x, y]) => ` L${x} ${y}`).join("") : ` L${first[0]} ${first[1]}`);
}

const firstName = (name: string) => name.split(" ")[0];

/** Where the picture sits inside `frame`, letterboxed like `object-fit: contain`. */
function useContentRect(element: HTMLElement | null) {
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (!element) return;
    let media: HTMLVideoElement | HTMLCanvasElement | null = null;
    const measure = () => {
      media = element.querySelector("video, canvas");
      const box = element.getBoundingClientRect();
      const natural = media instanceof HTMLVideoElement ? [media.videoWidth, media.videoHeight] : media ? [media.width, media.height] : [0, 0];
      const [width, height] = natural[0] && natural[1] ? natural : [16, 9];
      const scale = Math.min(box.width / width, box.height / height);
      if (!Number.isFinite(scale) || scale <= 0) return setRect(null);
      const next = { width: width * scale, height: height * scale, left: (box.width - width * scale) / 2, top: (box.height - height * scale) / 2 };
      setRect(previous => previous && Math.abs(previous.width - next.width) < 0.5 && Math.abs(previous.height - next.height) < 0.5
        && Math.abs(previous.left - next.left) < 0.5 && Math.abs(previous.top - next.top) < 0.5 ? previous : next);
    };
    measure();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(element);
    // The picture's own size: a video learns it with its first frame; a canvas changes it with the stream.
    const attributes = new MutationObserver(measure);
    attributes.observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ["width", "height"] });
    element.addEventListener("loadedmetadata", measure, true);
    element.addEventListener("resize", measure, true);
    return () => {
      resize?.disconnect();
      attributes.disconnect();
      element.removeEventListener("loadedmetadata", measure, true);
      element.removeEventListener("resize", measure, true);
    };
  }, [element]);
  return rect;
}

/**
 * Drawings and pointers over the screen in focus, sized to the picture, and
 * (while pointing or drawing) the surface that captures the mouse.
 */
export function AnnotationLayer({ frame, screen, store, annotations, participants, selfId, active, tool, pen, color }: {
  /** The element holding the screen's video or canvas. */
  frame: HTMLElement | null;
  /** The sharer's peer. */
  screen: string;
  store: ScreenAnnotations;
  annotations: AnnotationState;
  participants: VoiceParticipant[];
  selfId?: string;
  /** Pointing or drawing now, with `tool`. */
  active: boolean;
  tool: AnnotationTool;
  pen: DrawTool;
  color: DrawColor;
}) {
  const t = useT(messages);
  const rect = useContentRect(frame);
  const [mine, setMine] = useState<ScreenPoint | null>(null);
  const drawingNow = useRef(false);
  const strokes = annotations.boards[screen] ?? [];
  const pointers = Object.values(annotations.pointers[screen] ?? {});
  const nameOf = (userId: string) => participants.find(p => p.user.id === userId)?.user.name;
  const pointing = active && tool === "point";
  const drawing = active && tool === "draw";
  useEffect(() => { if (!pointing) setMine(null); }, [pointing]);

  if (!rect) return null;
  const at = (event: ReactPointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return toPoint((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
  };

  return <div className={styles.layer} style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
    <Drawings strokes={strokes} nameOf={nameOf} selfId={selfId} />
    {pointers.map(pointer => <Cursor key={pointer.peerId} pointer={pointer} name={nameOf(pointer.userId)} />)}
    {pointing && mine && <Cursor pointer={{ peerId: "", userId: selfId ?? "", at: mine, seen: 0 }} name={t("you")} color="#d4f542" />}

    {pointing && <div className={`${styles.surface} ${styles.pointSurface}`} role="application" aria-label={t("pointArea")}
      onPointerMove={event => { const point = at(event); setMine(point); store.point(screen, point); }}
      onPointerLeave={() => { setMine(null); store.stopPointing(); }} />}
    {drawing && <div className={`${styles.surface} ${styles.drawSurface}`} role="application" aria-label={t("drawArea")}
      onPointerDown={event => {
        if (event.button !== 0) return;
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Not every pointer can be captured. */ }
        drawingNow.current = store.startStroke(screen, pen, color, at(event));
      }}
      onPointerMove={event => {
        if (!drawingNow.current) return;
        const events = "getCoalescedEvents" in event.nativeEvent ? event.nativeEvent.getCoalescedEvents() : [];
        if (events.length > 1) {
          const box = event.currentTarget.getBoundingClientRect();
          for (const e of events) store.extendStroke(toPoint((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height));
        } else store.extendStroke(at(event));
      }}
      onPointerUp={() => { drawingNow.current = false; store.endStroke(); }}
      onPointerCancel={() => { drawingNow.current = false; store.endStroke(); }} />}
  </div>;
}

/**
 * The strokes, filling their parent, with the name of who drew them: one
 * per person, on their latest stroke, so many strokes don't bury the screen
 * in tags (our own go without).
 */
export function Drawings({ strokes, nameOf, selfId }: { strokes: ScreenStroke[]; nameOf: (userId: string) => string | undefined; selfId?: string }) {
  const tags = new Map<string, ScreenStroke>();
  for (const stroke of strokes) if (stroke.userId !== selfId && stroke.points.length) tags.set(stroke.userId, stroke);
  return <>
    <svg className={styles.ink} viewBox={`0 0 ${SCALE} ${SCALE}`} preserveAspectRatio="none" aria-hidden>
      {strokes.map(stroke => {
        const style = strokeStyle(stroke.tool);
        return <path key={`${stroke.userId}:${stroke.id}`} d={strokePath(stroke.points)} fill="none" stroke={DRAW_COLORS[stroke.color]}
          strokeWidth={style.width} strokeOpacity={style.opacity} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
    {[...tags.values()].map(stroke => {
      const name = nameOf(stroke.userId);
      if (!name) return null;
      const hex = DRAW_COLORS[stroke.color];
      const [x, y] = stroke.points[0];
      return <span key={stroke.userId} className={styles.tag} aria-hidden
        style={{ left: `${x / 100}%`, top: `${y / 100}%`, background: hex, color: LIGHT_COLORS.has(hex) ? "#1a1a1a" : "#ffffff" }}>{firstName(name)}</span>;
    })}
  </>;
}

export function Cursor({ pointer, name, color }: { pointer: Pointer; name?: string; color?: string }) {
  const hex = color ?? pointerColor(pointer.userId);
  const [x, y] = pointer.at;
  return <span className={styles.cursor} style={{ left: `${x / 100}%`, top: `${y / 100}%` }} aria-hidden>
    <svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 8-7 2.5L10 20z" fill={hex} stroke="#ffffff" strokeWidth="1.6" strokeLinejoin="round" /></svg>
    {name && <span className={styles.cursorTag} style={{ background: hex, color: LIGHT_COLORS.has(hex) ? "#1a1a1a" : "#ffffff" }}>{firstName(name)}</span>}
  </span>;
}

/** Who else points at the screen in focus, as colored dots and a label. */
export function PointersBadge({ pointers, participants, selfPointing }: { pointers: Pointer[]; participants: VoiceParticipant[]; selfPointing: boolean }) {
  const t = useT(messages);
  const names = pointers.map(p => participants.find(x => x.user.id === p.userId)?.user.name).filter((name): name is string => !!name).map(firstName);
  if (selfPointing) names.push(t("you").toLowerCase());
  if (!names.length) return null;
  return <span className={styles.pointers} role="status">
    <span className={styles.dots} aria-hidden>
      {pointers.map(p => <span key={p.peerId} style={{ background: pointerColor(p.userId) }} />)}
      {selfPointing && <span style={{ background: "#d4f542" }} />}
    </span>
    {names.length === 1 ? t("pointingOne", { name: names[0] }) : t("pointingMany", { count: names.length })}
  </span>;
}

/**
 * The split button of the screen in focus: the main part turns the chosen
 * tool on and off, the arrow opens the menu to pick pointing or drawing, ask
 * to draw, or (on our screen) choose who draws.
 */
export function ToolButton({ tool, active, canDraw, mustAsk, asked, owner, mine, requests, onToggle, onPick, onAsk, onPermissions }: {
  tool: AnnotationTool;
  active: boolean;
  canDraw: boolean;
  /** The sharer picks who draws, and we are not among them. */
  mustAsk: boolean;
  asked: boolean;
  /** First name of whoever shares the screen. */
  owner: string;
  mine: boolean;
  /** People asking to draw on our screen. */
  requests: number;
  onToggle: () => void;
  onPick: (tool: AnnotationTool) => void;
  onAsk: () => void;
  onPermissions: () => void;
}) {
  const t = useT(messages);
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>("[role=menuitemradio]:not([aria-disabled=true]), button:not(:disabled)")?.focus();
    const away = (event: PointerEvent) => { if (!wrapper.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); wrapper.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus(); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", escape); };
  }, [open]);
  const draw = tool === "draw";
  const label = draw ? (active ? t("drawing") : t("draw")) : (active ? t("pointing") : t("point"));
  const close = (then: () => void) => () => { setOpen(false); then(); };

  return <span ref={wrapper} className={styles.toolWrap}>
    <span className={styles.split}>
      <button type="button" className={`${styles.toolMain}`} aria-pressed={active} title={active ? t("stopToolHint") : draw ? t("drawHint") : t("pointHint")}
        onClick={() => draw && !canDraw ? setOpen(true) : onToggle()}>
        {draw ? <Pencil size={16} aria-hidden /> : <MousePointer2 size={16} aria-hidden />}{label}
      </button>
      <button type="button" className={styles.toolArrow} aria-pressed={active} aria-haspopup="menu" aria-expanded={open} aria-label={t("chooseTool")}
        onClick={() => setOpen(!open)}>
        <ChevronDown size={14} aria-hidden />
        {mine && requests > 0 && <span className="count-badge" aria-label={t("drawRequestsCount", { count: requests })}>{requests}</span>}
      </button>
    </span>
    {open && <div ref={menu} role="menu" aria-label={t("toolMenu")} className={styles.menu}>
      <MenuChoice icon={<MousePointer2 size={16} />} title={t("point")} description={t("pointDesc")} checked={!draw} onPick={close(() => onPick("point"))} />
      <MenuChoice icon={<Pencil size={16} />} title={t("draw")} description={canDraw ? t("drawDesc") : t("drawLocked", { name: owner })} checked={draw}
        disabled={!canDraw} onPick={close(() => onPick("draw"))} />
      {mustAsk && <button type="button" className={`${styles.menuItem} ${styles.menuAsk}`} disabled={asked} onClick={close(onAsk)}>{asked ? t("askSent") : t("askToDraw")}</button>}
      {mine && <>
        <span className={styles.menuSeparator} aria-hidden />
        <button type="button" role="menuitem" className={`${styles.menuItem} ${styles.menuStrong}`} onClick={close(onPermissions)}>
          <span className={styles.grow}>{t("whoCanDraw")}</span>
          {requests > 0 && <span className="count-badge" aria-label={t("drawRequestsCount", { count: requests })}>{requests}</span>}
        </button>
      </>}
    </div>}
  </span>;
}

function MenuChoice({ icon, title, description, checked, disabled = false, onPick }: {
  icon: ReactNode; title: string; description: string; checked: boolean; disabled?: boolean; onPick: () => void;
}) {
  return <button type="button" role="menuitemradio" className={styles.menuItem} aria-checked={checked} aria-disabled={disabled}
    onClick={() => { if (!disabled) onPick(); }}>
    <span className={styles.menuIcon} aria-hidden>{icon}</span>
    <span className={styles.grow}><b>{title}</b><small>{description}</small></span>
    {checked && <Check size={16} className={styles.menuCheck} aria-hidden />}
  </button>;
}

/** Pen or highlighter, color, undo and erase, while drawing on the screen in focus. */
export function DrawToolbar({ pen, color, mine, onPen, onColor, onUndo, onClear, onDone }: {
  pen: DrawTool; color: DrawColor; mine: boolean;
  onPen: (pen: DrawTool) => void; onColor: (color: DrawColor) => void;
  onUndo: () => void; onClear: () => void; onDone: () => void;
}) {
  const t = useT(messages);
  const clear = mine ? t("clearAll") : t("clearMine");
  return <div role="toolbar" aria-label={t("drawTools")} className={styles.toolbar}>
    <button type="button" className={styles.tool} aria-pressed={pen === "pen"} aria-label={t("pen")} title={t("pen")} onClick={() => onPen("pen")}><Pencil size={18} /></button>
    <button type="button" className={styles.tool} aria-pressed={pen === "marker"} aria-label={t("marker")} title={t("marker")} onClick={() => onPen("marker")}><Highlighter size={18} /></button>
    <span className={styles.toolbarSeparator} aria-hidden />
    {(Object.keys(DRAW_COLORS) as DrawColor[]).map(key => <button key={key} type="button" className={styles.swatch} aria-pressed={color === key}
      aria-label={t(COLOR_KEYS[key])} title={t(COLOR_KEYS[key])} style={{ background: DRAW_COLORS[key] }} onClick={() => onColor(key)} />)}
    <span className={styles.toolbarSeparator} aria-hidden />
    <button type="button" className={styles.tool} aria-label={t("undo")} title={`${t("undo")} (Ctrl+Z)`} onClick={onUndo}><Undo2 size={18} /></button>
    <button type="button" className={styles.tool} aria-label={clear} title={clear} onClick={onClear}><Trash2 size={18} /></button>
    <button type="button" className="button primary small" onClick={onDone}>{t("doneDrawing")}</button>
  </div>;
}

/**
 * Who may draw on the screen we share: everyone, the people picked (the
 * others may ask) or only us; the requests; and erasing the drawings.
 */
export function DrawPermissions({ policy, people, selfName, selfAvatar, selfAvatarStill, requests, onPolicy, onAllow, onDeny, onClearMine, onClearAll, onClose }: {
  policy: DrawPolicy;
  /** Everyone else in the room, one entry per account. */
  people: VoiceParticipant[];
  selfName: string;
  selfAvatar?: string | null;
  selfAvatarStill?: string | null;
  requests: User[];
  onPolicy: (mode: DrawMode, allowed: string[]) => void;
  onAllow: (userId: string) => void;
  onDeny: (userId: string) => void;
  onClearMine: () => void;
  onClearAll: () => void;
  onClose: () => void;
}) {
  const t = useT(messages);
  const tc = useT(common);
  const pickMode = (mode: DrawMode) => {
    // Picking people right after "everyone" starts from whoever is here, so nobody loses the pen unasked.
    const allowed = mode === "chosen" && policy.mode === "everyone" && !policy.allowed.length ? people.map(p => p.user.id) : policy.allowed;
    onPolicy(mode, allowed);
  };
  const toggle = (userId: string, on: boolean) =>
    onPolicy("chosen", on ? [...policy.allowed, userId] : policy.allowed.filter(id => id !== userId));

  return <aside className={styles.panel} aria-labelledby="draw-perms-title">
    <div className={styles.panelHead}>
      <h2 id="draw-perms-title">{t("whoCanDraw")}</h2>
      <button type="button" className="icon-button small" aria-label={tc("close")} title={tc("close")} onClick={onClose}><X size={18} /></button>
    </div>
    <div className={styles.panelBody}>
      <p className={styles.lede}>{t("drawPanelLede")}</p>
      <div role="radiogroup" aria-label={t("drawPermission")} className={styles.segmented}>
        {(Object.keys(MODE_KEYS) as DrawMode[]).map(mode => <button key={mode} type="button" role="radio" aria-checked={policy.mode === mode}
          onClick={() => pickMode(mode)}>{t(MODE_KEYS[mode][0])}</button>)}
      </div>
      <p className={styles.hint}>{t(MODE_KEYS[policy.mode][1])}</p>

      {requests.length > 0 && policy.mode === "chosen" && <section aria-labelledby="draw-requests-title" className={styles.section}>
        <h3 id="draw-requests-title">{t("drawRequests")}</h3>
        {requests.map(request => <div key={request.id} className={styles.request}>
          <Avatar name={request.name} src={request.avatar} still={request.avatarStill} size="sm" />
          <p>{t("wantsToDraw", { name: firstName(request.name) })}</p>
          <button type="button" className="button secondary small" onClick={() => onDeny(request.id)}>{t("deny")}</button>
          <button type="button" className="button primary small" onClick={() => onAllow(request.id)}>{t("allow")}</button>
        </div>)}
      </section>}

      <section aria-labelledby="draw-people-title" className={styles.section}>
        <h3 id="draw-people-title">{t("inRoom")}</h3>
        <div className={styles.person}>
          <Avatar name={selfName} src={selfAvatar} still={selfAvatarStill} size="sm" />
          <p>{t("you")}</p>
          <small>{t("always")}</small>
        </div>
        {people.map(p => {
          const on = policyAllows(policy, p.user.id);
          return <div key={p.user.id} className={styles.person}>
            <Avatar name={p.user.name} src={p.user.avatar} still={p.user.avatarStill} size="sm" />
            <p>{p.user.name}</p>
            <input type="checkbox" role="switch" className="switch" checked={on} disabled={policy.mode !== "chosen"}
              aria-label={t("allowToDraw", { name: p.user.name })} onChange={event => toggle(p.user.id, event.target.checked)} />
          </div>;
        })}
      </section>

      <div className={styles.panelFoot}>
        <button type="button" className="button secondary" onClick={onClearMine}>{t("clearMine")}</button>
        <button type="button" className="button secondary" onClick={onClearAll}>{t("clearAll")}</button>
      </div>
    </div>
  </aside>;
}
