import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { useT } from "@/i18n";
import { common } from "@/locales/common";
import { ui } from "@/locales/ui";
import "./FloatingPanel.css";

/** Distance from the panel to the right edge of the area it floats over. */
export const PANEL_EDGE = 16;

/** A width remembered across sessions, kept within `min` and `max`. */
export function usePanelWidth(key: string, initial: number, min: number, max: number) {
  const clamp = (value: number) => Math.round(Math.min(max, Math.max(min, value)));
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(key));
      return saved ? clamp(saved) : initial;
    } catch {
      return initial;
    }
  });
  const change = (value: number) => {
    const next = clamp(value);
    setWidth(next);
    try { localStorage.setItem(key, String(next)); } catch { /* Not saved: it still works for this session. */ }
  };
  return [width, change] as const;
}

/**
 * Side panel floating over the right of its positioned parent, with a handle to resize it.
 * The content behind leaves room for it through `--panel-width` (see `.stage.has-panel`).
 */
export function FloatingPanel({ title, label, width, min, max, onResize, onClose, closeLabel, actions, className = "", children }: {
  title: string;
  /** Accessible name of the panel. */
  label: string;
  width: number;
  min: number;
  max: number;
  onResize: (width: number) => void;
  onClose: () => void;
  /** Name of the close button; "Fechar" by default. */
  closeLabel?: string;
  /** Extra buttons in the header, before the close one. */
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const t = useT(ui);
  const tc = useT(common);
  const close = closeLabel ?? tc("close");
  const panel = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState(false);
  const resize = useRef(onResize);
  resize.current = onResize;

  useEffect(() => {
    if (!dragging) return;
    const move = (event: globalThis.PointerEvent) => {
      const parent = panel.current?.offsetParent;
      if (parent) resize.current(parent.getBoundingClientRect().right - PANEL_EDGE - event.clientX);
    };
    const up = () => setDragging(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [dragging]);

  const start = (event: PointerEvent) => { event.preventDefault(); setDragging(true); };
  const key = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft") { event.preventDefault(); onResize(width + 20); }
    if (event.key === "ArrowRight") { event.preventDefault(); onResize(width - 20); }
  };

  return <aside ref={panel} className={`floating-panel ${dragging ? "resizing" : ""} ${className}`} aria-label={label}
    style={{ "--panel-width": `${width}px` } as CSSProperties}>
    <div className="floating-panel-handle" role="separator" aria-orientation="vertical" aria-label={t("panelWidth", { label })}
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} tabIndex={0} title={t("resizeHint")}
      onPointerDown={start} onKeyDown={key}><span aria-hidden="true" /></div>
    <header className="floating-panel-header">
      <h2>{title}</h2>
      {actions}
      <button type="button" className="icon-button small" aria-label={close} title={close} onClick={onClose}><X size={18} /></button>
    </header>
    {children}
  </aside>;
}

