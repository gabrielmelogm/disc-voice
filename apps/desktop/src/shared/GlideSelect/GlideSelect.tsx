import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import "./GlideSelect.css";

// Adapted from React Bits' GlideSelect (MIT): typed, with the app's colors and
// lucide icons, the menu in a portal (so a scrolling dialog doesn't cut it)
// and a pick on release over a row.

export interface GlideOption {
  value: string;
  label: ReactNode;
  /** Shown muted at the right. */
  tag?: string;
}

const ROW = 36;
const GAP = 1;
const STEP = ROW + GAP;
const MENU_GAP = 6;
const MAX_MENU = 280;
const POP_OUT = 120;

const textOf = (option: GlideOption) => (typeof option.label === "string" ? option.label : option.value);

/** The next row (after `from`, wrapping) whose text starts with `letter`. */
function typeahead(options: GlideOption[], from: number, letter: string) {
  const lower = letter.toLowerCase();
  for (let k = 1; k <= options.length; k++) {
    const i = (from + k) % options.length;
    if (textOf(options[i]).toLowerCase().startsWith(lower)) return i;
  }
  return from;
}

type Phase = "closed" | "open" | "closing";

export function GlideSelect({ options, value, onChange, placeholder = "", id, ariaLabel, disabled = false, className = "" }: {
  options: GlideOption[];
  value: string;
  onChange: (value: string) => void;
  /** Shown while no option matches `value`. */
  placeholder?: string;
  /** For a `<label htmlFor>`. */
  id?: string;
  /** Name when there is no label. */
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}) {
  const selected = options.findIndex(option => option.value === value);
  const [phase, setPhase] = useState<Phase>("closed");
  const [active, setActive] = useState<number | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number; width: number; side: "top" | "bottom" } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  /** The next pill move jumps (opening, keys) instead of gliding. */
  const instant = useRef(false);
  const closeTimer = useRef(0);
  const listId = useId();

  const open = (viaKey: boolean) => {
    if (disabled) return;
    window.clearTimeout(closeTimer.current);
    const box = triggerRef.current!.getBoundingClientRect();
    const height = Math.min(MAX_MENU, options.length * STEP + 8);
    const below = box.bottom + MENU_GAP + height <= window.innerHeight || box.top - MENU_GAP - height < 0;
    setPlace({ left: box.left, width: box.width, top: below ? box.bottom + MENU_GAP : box.top - MENU_GAP, side: below ? "bottom" : "top" });
    instant.current = true;
    setActive(selected >= 0 ? selected : viaKey ? 0 : null);
    setPhase("open");
  };

  const close = (pop: boolean) => {
    setActive(null);
    window.clearTimeout(closeTimer.current);
    const menu = menuRef.current;
    if (!pop || !menu) { setPhase("closed"); return; }
    menu.dataset.state = "closed";
    setPhase("closing");
    closeTimer.current = window.setTimeout(() => setPhase("closed"), POP_OUT + 20);
  };

  const pick = (index: number) => {
    const option = options[index];
    close(false);
    triggerRef.current?.focus({ preventScroll: true });
    if (option && option.value !== value) onChange(option.value);
  };

  // Opening: grow out of the trigger's corner, the pill already on the chosen row.
  useLayoutEffect(() => {
    if (phase !== "open") return;
    const menu = menuRef.current;
    if (!menu) return;
    menu.dataset.state = "closed";
    void menu.offsetHeight;
    menu.dataset.state = "open";
    menu.querySelector<HTMLElement>(`[data-index="${Math.max(0, selected)}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [phase]);

  useLayoutEffect(() => {
    const pill = pillRef.current;
    if (!pill || phase !== "open") return;
    if (active === null) { pill.style.opacity = "0"; return; }
    const jump = instant.current || pill.style.opacity !== "1";
    pill.style.transitionDuration = jump ? "0ms, 150ms" : "";
    pill.style.transform = `translateY(${active * STEP}px)`;
    pill.style.opacity = "1";
    if (instant.current) menuRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
    instant.current = false;
  }, [active, phase]);

  useEffect(() => {
    if (phase === "closed") return undefined;
    const inside = (target: EventTarget | null) => target instanceof Node && (!!menuRef.current?.contains(target) || !!triggerRef.current?.contains(target));
    const down = (event: PointerEvent) => { if (!inside(event.target)) close(true); };
    // Scrolling or resizing would leave it pointing at nothing.
    const scroll = (event: Event) => { if (!(event.target instanceof Node && menuRef.current?.contains(event.target))) close(false); };
    const away = () => close(false);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, [phase]);

  useEffect(() => { if (disabled && phase !== "closed") close(false); }, [disabled]);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const { key } = event;
    const last = options.length - 1;
    const current = active ?? Math.max(0, selected);
    if (phase !== "open") {
      if (key === "Enter" || key === " " || key === "ArrowDown" || key === "ArrowUp") { event.preventDefault(); open(true); }
      return;
    }
    const go = (index: number) => { event.preventDefault(); instant.current = true; setActive(Math.min(last, Math.max(0, index))); };
    if (key === "ArrowDown" || key === "ArrowUp") go(active === null ? current : current + (key === "ArrowDown" ? 1 : -1));
    else if (key === "Home" || key === "End") go(key === "Home" ? 0 : last);
    else if (key === "Enter" || key === " ") { event.preventDefault(); pick(current); }
    else if (key === "Escape") { event.preventDefault(); event.stopPropagation(); close(false); }
    else if (key === "Tab") close(false);
    else if (key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) go(typeahead(options, current, key));
  };

  const rowOf = (target: EventTarget | null) => {
    const row = target instanceof Element ? target.closest<HTMLElement>("[data-index]") : null;
    return row ? Number(row.dataset.index) : null;
  };

  // The label blurs in only when the value changes, not on the first render.
  const shown = useRef(value);
  const swapped = shown.current !== value;
  useEffect(() => { shown.current = value; }, [value]);

  const label = selected >= 0 ? options[selected].label : placeholder;
  const menu = phase !== "closed" && place && createPortal(
    <div ref={menuRef} className="glide-select__menu" data-state="open" data-side={place.side}
      style={{ left: place.left, top: place.top, width: place.width, ...(place.side === "top" ? { translate: "0 -100%" } : {}) }}>
      <div id={listId} role="listbox" aria-label={ariaLabel} aria-labelledby={ariaLabel ? undefined : id} className="glide-select__list"
        data-live={active !== null ? "" : undefined}
        onPointerOver={(event: ReactPointerEvent) => { if (event.pointerType === "touch") return; const i = rowOf(event.target); if (i !== null && i !== active) setActive(i); }}
        onPointerUp={(event: ReactPointerEvent) => { if (event.button !== 0) return; const i = rowOf(event.target); if (i !== null) pick(i); }}>
        <span ref={pillRef} className="glide-select__pill" aria-hidden="true" />
        {options.map((option, index) => (
          <div key={option.value} id={`${listId}-${index}`} role="option" aria-selected={index === selected} data-index={index} className="glide-select__option">
            <span className="glide-select__name">{option.label}</span>
            {option.tag && <span className="glide-select__tag">{option.tag}</span>}
            <span className="glide-select__check" data-on={index === selected ? "" : undefined} aria-hidden="true"><Check size={15} strokeWidth={2.5} /></span>
          </div>
        ))}
      </div>
    </div>,
    triggerRef.current?.closest("dialog[open]") ?? document.body,
  );

  return <div className={`glide-select${className ? ` ${className}` : ""}`} data-disabled={disabled ? "" : undefined}>
    <button ref={triggerRef} id={id} type="button" role="combobox" className="glide-select__trigger"
      aria-haspopup="listbox" aria-expanded={phase === "open"} aria-controls={phase !== "closed" ? listId : undefined}
      aria-activedescendant={phase === "open" && active !== null ? `${listId}-${active}` : undefined}
      aria-label={ariaLabel} disabled={disabled}
      onPointerDown={event => {
        if (event.button !== 0 || disabled) return;
        // Keeps the focus on the trigger (the menu works through it).
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        if (phase === "open") close(true);
        else open(false);
      }}
      onKeyDown={onKey}>
      <span className="glide-select__label" key={value} data-swap={swapped ? "" : undefined} data-empty={selected < 0 ? "" : undefined}>{label}</span>
      <span className="glide-select__chevron" aria-hidden="true"><ChevronDown size={16} strokeWidth={2.25} /></span>
    </button>
    {menu}
  </div>;
}
