import { useLayoutEffect, useRef, type FocusEvent, type HTMLAttributes, type PointerEvent as ReactPointerEvent } from "react";
import "./GlideMenu.css";

// The glide of React Bits' GlideSelect (MIT) for the app's popover menus:
// the menu grows out of its button's corner and a pill slides to the item
// under the pointer (or focused), from the chosen one.

/** The item an event is on, if it can be used. */
function itemAt(target: EventTarget | null, menu: HTMLElement | null) {
  const item = target instanceof Element ? target.closest<HTMLElement>("button, [role^='menuitem']") : null;
  return item && menu?.contains(item) && !item.matches(":disabled") ? item : null;
}

/**
 * Slides `pill` (a `.glide-menu__pill` in the same positioned box as `item`)
 * over `item`, or hides it when there is none. It jumps instead when asked,
 * and when it was hidden.
 */
export function glidePill(pill: HTMLElement, item: HTMLElement | null, jump = false) {
  if (!item) { pill.style.opacity = "0"; return; }
  pill.style.transitionDuration = jump || pill.style.opacity !== "1" ? "0ms, 0ms, 0ms, 150ms" : "";
  pill.style.transform = `translate(${item.offsetLeft}px, ${item.offsetTop}px)`;
  pill.style.width = `${item.offsetWidth}px`;
  pill.style.height = `${item.offsetHeight}px`;
  if (item.classList.contains("danger")) pill.dataset.danger = "";
  else delete pill.dataset.danger;
  pill.style.opacity = "1";
}

/** A `.popover-menu` with the glide; takes the same props as the div it replaces. */
export function GlideMenu({ className = "", children, onPointerOver, onFocus, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);

  const move = (item: HTMLElement, jump: boolean) => {
    if (!pill.current || !ref.current) return;
    glidePill(pill.current, item, jump);
    ref.current.dataset.live = "";
  };

  // Opens with the pill on the chosen item, so the first move glides from there.
  useLayoutEffect(() => {
    const chosen = ref.current?.querySelector<HTMLElement>("[aria-checked='true']");
    if (chosen) move(chosen, true);
  }, []);

  return <div ref={ref} className={`glide-menu ${className}`} {...rest}
    onPointerOver={(event: ReactPointerEvent<HTMLDivElement>) => {
      onPointerOver?.(event);
      const item = itemAt(event.target, ref.current);
      if (item && event.pointerType !== "touch") move(item, false);
    }}
    onFocus={(event: FocusEvent<HTMLDivElement>) => {
      onFocus?.(event);
      const item = itemAt(event.target, ref.current);
      if (item) move(item, false);
    }}>
    <span ref={pill} className="glide-menu__pill" aria-hidden="true" />
    {children}
  </div>;
}
