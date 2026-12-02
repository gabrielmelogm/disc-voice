import { useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { motionReduced } from "@/lib/motion";

// Drag physics adapted from React Bits' Shredder (MIT): the held card follows
// the pointer on a spring, leans with its sideways speed and lifts a little;
// the others slide to their new places on springs; on release it settles in.

/** Spring stiffness of the held card (and of its return to its place). */
const FOLLOW = 30;
const SETTLE = 16;
/** Spring of the cards that make room. */
const STACK_K = 320;
const STACK_C = 22;
const MAX_TILT = 6;
const LIFT = 1.04;
/** Pixels the pointer moves before a press becomes a drag (so clicks still work). */
const THRESHOLD = 6;

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const ease = (from: number, to: number, dt: number, tau: number) => from + (to - from) * (1 - Math.exp(-dt / tau));
/** A critically damped spring toward `target`, exact for any `dt`. */
function spring(p: number, v: number, target: number, dt: number, omega: number): [number, number] {
  const offset = p - target;
  const term = v + omega * offset;
  const decay = Math.exp(-omega * dt);
  return [target + (offset + term * dt) * decay, (v - omega * term * dt) * decay];
}

interface Point { x: number; y: number }

/** Where the element sits in the layout (in viewport pixels), whatever transform it has now. */
function slotOf(el: HTMLElement): Point {
  const parent = el.parentElement;
  if (parent && el.offsetParent === parent) {
    const box = parent.getBoundingClientRect();
    return { x: box.left + parent.clientLeft + el.offsetLeft - parent.scrollLeft, y: box.top + parent.clientTop + el.offsetTop - parent.scrollTop };
  }
  const box = el.getBoundingClientRect();
  return { x: box.left, y: box.top };
}

interface Drag {
  key: string;
  el: HTMLElement;
  pointerId: number;
  phase: "press" | "drag" | "return";
  /** Pointer, and where it was pressed. */
  px: number; py: number; ox: number; oy: number;
  /** Where in the card it was grabbed. */
  gx: number; gy: number;
  /** Where the card is drawn, and its speed. */
  rx: number; ry: number; vx: number; vy: number;
  tilt: number; lift: number;
  /** The order before the drag, for Esc. */
  start: string[];
}

/** A card making room: its offset from its place, and speed. */
interface Body { x: number; y: number; vx: number; vy: number }

export interface SpringReorderItem {
  ref: (el: HTMLElement | null) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragStart: (event: { preventDefault: () => void }) => void;
}

/**
 * Reorders cards by dragging them with the pointer. `onOrder` gets the new
 * order of `keys` as the card passes over the others (`done` false) and
 * when it is dropped (`done` true; Esc drops it back where it was).
 */
export function useSpringReorder(keys: string[], onOrder: (next: string[], done: boolean) => void) {
  const els = useRef(new Map<string, HTMLElement>());
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const bodies = useRef(new Map<string, Body>());
  /** Places measured right before an order change, to slide from. */
  const before = useRef<Map<string, Point> | null>(null);
  const drag = useRef<Drag | null>(null);
  const raf = useRef(0);
  const last = useRef(0);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const onOrderRef = useRef(onOrder);
  onOrderRef.current = onOrder;
  const detach = useRef<() => void>(() => {});

  const paint = (key: string, el: HTMLElement) => {
    const d = drag.current;
    if (d && d.key === key && d.phase !== "press") {
      const slot = slotOf(d.el);
      el.style.transform = `translate3d(${(d.rx - slot.x).toFixed(2)}px, ${(d.ry - slot.y).toFixed(2)}px, 0) rotate(${d.tilt.toFixed(2)}deg) scale(${d.lift.toFixed(4)})`;
      return;
    }
    const body = bodies.current.get(key);
    el.style.transform = body ? `translate3d(${body.x.toFixed(2)}px, ${body.y.toFixed(2)}px, 0)` : "";
  };

  const frame = (now: number) => {
    raf.current = 0;
    const dt = clamp((now - last.current) / 1000, 0, 0.05);
    last.current = now;
    const still = motionReduced();
    let busy = false;
    const d = drag.current;
    if (d && d.phase !== "press") {
      if (!d.el.isConnected) {
        drag.current = null;
      } else {
        const slot = slotOf(d.el);
        const target = d.phase === "drag" ? { x: d.px - d.gx, y: d.py - d.gy } : slot;
        if (still) {
          d.rx = target.x; d.ry = target.y; d.vx = 0; d.vy = 0; d.tilt = 0;
          d.lift = d.phase === "drag" ? LIFT : 1;
        } else {
          const omega = d.phase === "drag" ? FOLLOW : SETTLE;
          [d.rx, d.vx] = spring(d.rx, d.vx, target.x, dt, omega);
          [d.ry, d.vy] = spring(d.ry, d.vy, target.y, dt, omega);
          d.tilt = ease(d.tilt, d.phase === "drag" ? clamp(d.vx * 0.012, -MAX_TILT, MAX_TILT) : 0, dt, 0.09);
          d.lift = ease(d.lift, d.phase === "drag" ? LIFT : 1, dt, 0.12);
        }
        const settled = Math.abs(d.rx - target.x) < 0.2 && Math.abs(d.ry - target.y) < 0.2 && Math.abs(d.vx) < 2 && Math.abs(d.vy) < 2
          && Math.abs(d.lift - 1) < 0.002 && Math.abs(d.tilt) < 0.05;
        if (d.phase === "return" && settled) {
          d.el.style.transform = "";
          d.el.style.zIndex = "";
          delete d.el.dataset.dragging;
          drag.current = null;
        } else {
          paint(d.key, d.el);
          busy = true;
        }
      }
    }
    bodies.current.forEach((body, key) => {
      const el = els.current.get(key);
      if (!el || still) {
        bodies.current.delete(key);
        if (el) paint(key, el);
        return;
      }
      const steps = Math.max(1, Math.ceil(dt * 240));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        body.vx += (-STACK_K * body.x - STACK_C * body.vx) * h;
        body.vy += (-STACK_K * body.y - STACK_C * body.vy) * h;
        body.x += body.vx * h;
        body.y += body.vy * h;
      }
      if (Math.hypot(body.x, body.y) < 0.15 && Math.hypot(body.vx, body.vy) < 4) bodies.current.delete(key);
      else busy = true;
      paint(key, el);
    });
    if (busy) raf.current = requestAnimationFrame(frame);
  };

  const kick = () => {
    if (raf.current) return;
    last.current = performance.now();
    raf.current = requestAnimationFrame(frame);
  };

  /** Measures every card, then asks for the new order: the cards slide from here to their new places. */
  const reorder = (next: string[], done: boolean) => {
    const places = new Map<string, Point>();
    els.current.forEach((el, key) => places.set(key, slotOf(el)));
    before.current = places;
    onOrderRef.current(next, done);
  };

  useLayoutEffect(() => {
    const places = before.current;
    if (!places) return;
    before.current = null;
    let moved = false;
    els.current.forEach((el, key) => {
      const from = places.get(key);
      if (!from || (drag.current?.key === key && drag.current.phase !== "press")) return;
      const to = slotOf(el);
      const dx = from.x - to.x;
      const dy = from.y - to.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      const body = bodies.current.get(key) ?? { x: 0, y: 0, vx: 0, vy: 0 };
      body.x += dx;
      body.y += dy;
      bodies.current.set(key, body);
      paint(key, el);
      moved = true;
    });
    if (moved || drag.current) kick();
  });

  /** The card under the held card's center takes its place. */
  const aim = (d: Drag) => {
    const w = d.el.offsetWidth;
    const h = d.el.offsetHeight;
    const cx = d.px - d.gx + w / 2;
    const cy = d.py - d.gy + h / 2;
    const order = keysRef.current;
    for (const key of order) {
      if (key === d.key) continue;
      const el = els.current.get(key);
      if (!el) continue;
      const slot = slotOf(el);
      if (cx < slot.x || cx > slot.x + el.offsetWidth || cy < slot.y || cy > slot.y + el.offsetHeight) continue;
      const from = order.indexOf(d.key);
      const to = order.indexOf(key);
      if (from < 0 || from === to) return;
      const next = [...order];
      next.splice(from, 1);
      next.splice(to, 0, d.key);
      reorder(next, false);
      return;
    }
  };

  const finish = (cancel: boolean) => {
    const d = drag.current;
    detach.current();
    if (!d) return;
    if (d.phase === "press") {
      drag.current = null;
      return;
    }
    d.phase = "return";
    document.body.style.userSelect = "";
    d.el.parentElement?.removeAttribute("data-reordering");
    // The pointer comes up over the card: that is not a click on it.
    const swallow = (event: MouseEvent) => { event.stopPropagation(); event.preventDefault(); };
    window.addEventListener("click", swallow, true);
    window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    reorder(cancel ? d.start : keysRef.current, true);
    kick();
  };

  const begin = (d: Drag) => {
    const slot = slotOf(d.el);
    d.phase = "drag";
    d.rx = slot.x;
    d.ry = slot.y;
    d.gx = d.ox - slot.x;
    d.gy = d.oy - slot.y;
    d.start = [...keysRef.current];
    bodies.current.delete(d.key);
    d.el.dataset.dragging = "";
    d.el.style.zIndex = "5";
    document.body.style.userSelect = "none";
    // A list that doesn't scroll lets the card out of its edges while held.
    const list = d.el.parentElement;
    if (list && list.scrollWidth <= list.clientWidth + 1 && list.scrollHeight <= list.clientHeight + 1) list.setAttribute("data-reordering", "");
    kick();
  };

  /** Props for the card `key` (its ref callback stays the same across renders). */
  const item = (key: string): SpringReorderItem => {
    let ref = refs.current.get(key);
    if (!ref) {
      ref = (el: HTMLElement | null) => {
        if (el) els.current.set(key, el);
        else { els.current.delete(key); bodies.current.delete(key); }
      };
      refs.current.set(key, ref);
    }
    return {
      ref,
      // Images and links inside would start the browser's own drag.
      onDragStart: event => event.preventDefault(),
      onPointerDown: event => {
        if (event.button !== 0) return;
        const prev = drag.current;
        if (prev && prev.phase !== "return") return;
        if (prev) {
          // Still settling from the last drop: it slides the rest of the way like the others.
          const slot = slotOf(prev.el);
          bodies.current.set(prev.key, { x: prev.rx - slot.x, y: prev.ry - slot.y, vx: prev.vx, vy: prev.vy });
          prev.el.style.zIndex = "";
          delete prev.el.dataset.dragging;
          drag.current = null;
          paint(prev.key, prev.el);
          kick();
        }
        const el = els.current.get(key);
        if (!el) return;
        const d: Drag = {
          key, el, pointerId: event.pointerId, phase: "press",
          px: event.clientX, py: event.clientY, ox: event.clientX, oy: event.clientY,
          gx: 0, gy: 0, rx: 0, ry: 0, vx: 0, vy: 0, tilt: 0, lift: 1, start: [],
        };
        drag.current = d;
        const move = (e: PointerEvent) => {
          if (e.pointerId !== d.pointerId) return;
          d.px = e.clientX;
          d.py = e.clientY;
          if (d.phase === "press") {
            if (Math.hypot(d.px - d.ox, d.py - d.oy) < THRESHOLD) return;
            begin(d);
          }
          if (d.phase !== "drag") return;
          e.preventDefault();
          aim(d);
          kick();
        };
        const up = (e: PointerEvent) => { if (e.pointerId === d.pointerId) finish(e.type === "pointercancel"); };
        const onKey = (e: KeyboardEvent) => {
          if (e.key !== "Escape" || d.phase !== "drag") return;
          e.preventDefault();
          e.stopPropagation();
          finish(true);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", up);
        window.addEventListener("keydown", onKey, true);
        detach.current = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", up);
          window.removeEventListener("keydown", onKey, true);
          detach.current = () => {};
        };
      },
    };
  };

  useEffect(() => () => {
    detach.current();
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    if (drag.current && drag.current.phase !== "press") document.body.style.userSelect = "";
  }, []);

  return {
    item,
    /** Asks for a new order with the cards sliding to it (keyboard moves). */
    reorder: (next: string[]) => reorder(next, true),
  };
}
