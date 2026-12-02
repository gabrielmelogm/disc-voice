import { type ReactNode, useEffect, useRef, useState } from "react";
import { motionReduced } from "@/lib/motion";
import "./PulseIcon.css";

// The beat of React Bits' PulseHeart (MIT), for the icon of a toggle button:
// pressed with the pointer, the icon shrinks to a dot, turns into its new
// state there (40% in), springs back past its size and settles, while the
// button dips a little. The button keeps its own state and look.

const OUT = 0.4;
const DURATION = 500;
const DOT = 0.6;
const OVERSHOOT = 1.7;
const BEAT = 3;

const back = (k: number, c: number) => { const u = k - 1; return 1 + (c + 1) * u ** 3 + c * u ** 2; };
/** 0 → 1 at the flip, back to 0 (past it, by the overshoot) at the end. */
export const swellOf = (t: number, c = OVERSHOOT) => (t <= 0 ? 0 : t < OUT ? 1 - (1 - t / OUT) ** 3 : 1 - back((t - OUT) / (1 - OUT), c));

/** Wraps the icon inside a button; a pointer click on that button pulses it. */
export function PulseIcon({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const latest = useRef(children);
  latest.current = children;
  // The icon before the press, kept until the flip even if the state changes sooner.
  const [frozen, setFrozen] = useState<{ icon: ReactNode } | null>(null);

  useEffect(() => {
    const icon = ref.current;
    const button = icon?.closest("button");
    if (!icon || !button) return;
    let raf = 0;
    let pointer = false;
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      icon.style.transform = "";
      button.style.transform = "";
    };
    const onPointerDown = (event: PointerEvent) => { pointer = event.button === 0; };
    // A native listener: it runs before React's onClick changes the state, so
    // the icon from before the press is still the one in `latest`.
    const onClick = (event: MouseEvent) => {
      const viaPointer = pointer && event.detail !== 0;
      pointer = false;
      if (!viaPointer || raf || motionReduced()) return;
      setFrozen({ icon: latest.current });
      let swapped = false;
      const start = performance.now();
      const tick = (now: number) => {
        const t = Math.min(1, (now - start) / DURATION);
        const s = swellOf(t);
        icon.style.transform = `scale(${1 - (1 - DOT) * s})`;
        button.style.transform = `scale(${1 - (BEAT / 100) * s})`;
        if (!swapped && t >= OUT) { swapped = true; setFrozen(null); }
        if (t < 1) raf = requestAnimationFrame(tick);
        else { stop(); setFrozen(null); }
      };
      raf = requestAnimationFrame(tick);
    };
    button.addEventListener("pointerdown", onPointerDown);
    button.addEventListener("click", onClick);
    return () => {
      button.removeEventListener("pointerdown", onPointerDown);
      button.removeEventListener("click", onClick);
      stop();
    };
  }, []);

  return <span ref={ref} className="pulse-icon" data-pulsing={frozen ? "" : undefined}>{frozen ? frozen.icon : children}</span>;
}
