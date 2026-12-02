import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./WarmTooltip.css";

// Adapted from React Bits' WarmTooltip (MIT), without its animation library:
// CSS does the motion. A group (a toolbar) shares one label: the first one
// waits a moment and pops in; moving to a neighbour while it is "warm" glides
// the same label there, swapping its text.

/** Wait before a cold open, and how long the group stays warm after closing (ms). */
const DELAY = 400;
const WARM = 300;
/** Wait before closing, so crossing a gap between buttons doesn't flicker (ms). */
const GRACE = 80;
const POP_OUT = 130;
const SWAP = 140;
const GAP = 10;
const MARGIN = 8;
const PAD_X = 10;
const PAD_Y = 6;

type Mode = "cold" | "warm" | "move" | "instant";
type Phase = "closed" | "open" | "closing";

interface Shown { id: string; trigger: HTMLElement; content: ReactNode }
interface Layer { id: string; content: ReactNode; state: "in" | "out"; dir: number }

interface Group {
  show: (shown: Shown, mode: "cold" | "warm" | "instant") => void;
  hide: (id: string, instant: boolean) => void;
  isWarm: () => boolean;
}

const GroupContext = createContext<Group | null>(null);
const now = () => performance.now();
const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

/** Tooltips inside share one label that glides from one to the next. */
export function WarmTooltipGroup({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("closed");
  const [mode, setMode] = useState<Mode>("cold");
  const [layers, setLayers] = useState<Layer[]>([]);
  const [current, setCurrent] = useState<Shown | null>(null);
  const st = useRef({ phase: "closed" as Phase, current: null as Shown | null, warmUntil: -Infinity, closeTimer: 0, leaveTimer: 0, swapTimer: 0 });
  const boxRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const api = useRef<Group>(null!);

  const finishClose = () => {
    st.current.phase = "closed";
    st.current.current = null;
    setPhase("closed");
    setCurrent(null);
    setLayers([]);
  };

  const beginClose = (instant: boolean) => {
    if (st.current.phase !== "open") return;
    st.current.warmUntil = now() + WARM;
    if (instant) { finishClose(); return; }
    st.current.phase = "closing";
    setPhase("closing");
    st.current.closeTimer = window.setTimeout(finishClose, POP_OUT);
  };

  api.current = {
    isWarm: () => st.current.phase !== "closed" || now() < st.current.warmUntil,
    show: (shown, asked) => {
      window.clearTimeout(st.current.closeTimer);
      window.clearTimeout(st.current.leaveTimer);
      const prev = st.current.current;
      const showing = st.current.phase !== "closed" && prev;
      const next: Mode = showing && asked !== "instant" ? "move" : asked;
      if (showing && prev.id !== shown.id) {
        // The old text leaves the way the label moves; the new one comes from the other side.
        const dir = Math.sign(shown.trigger.getBoundingClientRect().left - prev.trigger.getBoundingClientRect().left) || 1;
        setLayers(old => [...old.filter(layer => layer.state === "in").map(layer => ({ ...layer, state: "out" as const, dir })), { id: shown.id, content: shown.content, state: "in", dir }]);
        // The old text has slid out by then (or at once, with less motion).
        window.clearTimeout(st.current.swapTimer);
        st.current.swapTimer = window.setTimeout(() => setLayers(old => old.filter(layer => layer.state === "in")), SWAP + 40);
      } else {
        setLayers([{ id: shown.id, content: shown.content, state: "in", dir: 0 }]);
      }
      st.current.current = shown;
      st.current.phase = "open";
      setCurrent(shown);
      setMode(next);
      setPhase("open");
    },
    hide: (id, instant) => {
      if (st.current.current?.id !== id || st.current.phase !== "open") return;
      window.clearTimeout(st.current.leaveTimer);
      if (instant) beginClose(true);
      else st.current.leaveTimer = window.setTimeout(() => beginClose(false), GRACE);
    },
  };

  // Places the label over its trigger, sized to its text; it glides there when moving.
  useLayoutEffect(() => {
    const box = boxRef.current;
    const text = textRef.current;
    if (!box || !text || !current || phase !== "open") return;
    const rect = current.trigger.getBoundingClientRect();
    const width = text.offsetWidth + PAD_X * 2;
    const height = text.offsetHeight + PAD_Y * 2;
    const x = rect.left + rect.width / 2;
    const left = clamp(x - width / 2, MARGIN, Math.max(MARGIN, window.innerWidth - MARGIN - width));
    const top = rect.top - GAP - height;
    if (mode === "move") box.dataset.glide = "";
    else delete box.dataset.glide;
    box.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
    box.style.width = `${width}px`;
    box.style.height = `${height}px`;
    box.style.setProperty("--wt-arrow", `${clamp(x - left, 12, width - 12).toFixed(1)}px`);
  }, [current, phase, mode, layers]);

  useEffect(() => {
    if (phase === "closed") return undefined;
    // A scroll or resize would leave it pointing at nothing; a hidden window, at nobody.
    const away = () => { if (st.current.current) api.current.hide(st.current.current.id, true); };
    const hidden = () => { if (document.visibilityState === "hidden") away(); };
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [phase]);

  useEffect(() => () => {
    window.clearTimeout(st.current.closeTimer);
    window.clearTimeout(st.current.leaveTimer);
    window.clearTimeout(st.current.swapTimer);
  }, []);

  const group = useMemo<Group>(() => ({
    show: (shown, mode) => api.current.show(shown, mode),
    hide: (id, instant) => api.current.hide(id, instant),
    isWarm: () => api.current.isWarm(),
  }), []);

  const live = layers.find(layer => layer.state === "in");
  return <GroupContext.Provider value={group}>
    {children}
    {phase !== "closed" && current && createPortal(
      // Screen readers get each trigger's own description; this is only the picture of it.
      <span ref={boxRef} className="warm-tooltip" data-phase={phase} data-mode={mode} aria-hidden="true">
        <span className="warm-tooltip__box">
          {layers.map(layer => <span key={layer.id} className="warm-tooltip__layer" data-state={layer.state}
            style={{ "--wt-dir": layer.dir } as CSSProperties}>
            <span ref={layer === live ? textRef : undefined} className="warm-tooltip__text">{layer.content}</span>
          </span>)}
          <span className="warm-tooltip__arrow" />
        </span>
      </span>,
      document.body,
    )}
  </GroupContext.Provider>;
}

function Trigger({ content, className, disabled = false, children }: { content: ReactNode; className?: string; disabled?: boolean; children: ReactNode }) {
  const group = useContext(GroupContext)!;
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  const timer = useRef(0);
  const shown = (): Shown => ({ id, trigger: ref.current!, content });

  const hide = (instant: boolean) => {
    window.clearTimeout(timer.current);
    group.hide(id, instant);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => { if (disabled) hide(true); }, [disabled]);

  return <span ref={ref} className={`warm-tooltip__trigger${className ? ` ${className}` : ""}`}
    onPointerEnter={(event: ReactPointerEvent) => {
      if (disabled || event.pointerType === "touch" || event.buttons !== 0) return;
      if (group.isWarm()) { group.show(shown(), "warm"); return; }
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => group.show(shown(), "cold"), DELAY);
    }}
    onPointerLeave={(event: ReactPointerEvent) => { if (event.pointerType !== "touch") hide(false); }}
    // Pressing the button is doing it: the label steps aside.
    onPointerDown={() => hide(true)}
    onFocus={(event: FocusEvent) => { if (!disabled && (event.target as Element).matches?.(":focus-visible")) group.show(shown(), "instant"); }}
    onBlur={() => hide(true)}
    onKeyDown={(event: KeyboardEvent) => { if (event.key === "Escape") hide(true); }}>
    {children}
  </span>;
}

/**
 * A label over `children` (a button) on hover and keyboard focus. Inside a
 * WarmTooltipGroup it shares the group's label; alone it has its own.
 */
export function WarmTooltip({ content, className, disabled, children }: {
  content: ReactNode;
  /** Classes of the wrapper around the trigger. */
  className?: string;
  /** Doesn't show (and closes) — e.g. while the button's own menu is open. */
  disabled?: boolean;
  children: ReactNode;
}) {
  const trigger = <Trigger content={content} className={className} disabled={disabled}>{children}</Trigger>;
  return useContext(GroupContext) ? trigger : <WarmTooltipGroup>{trigger}</WarmTooltipGroup>;
}
