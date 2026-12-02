import { motionReduced } from "@/lib/motion";

// The burst of React Bits' ClickSpark (MIT), as a function: a short-lived
// canvas over the page draws dashes flying out of a point, then goes. Only
// its "line" sparks and the ring are kept.

export interface SparkOptions {
  /** Colors the sparks take in turn. */
  colors?: string[];
  count?: number;
  /** Length of a spark, px. */
  size?: number;
  /** Thickness, px. */
  width?: number;
  /** How far they fly, px. */
  radius?: number;
  duration?: number;
  /** 0 is a perfect star; up to 1 varies angle, length and speed. */
  randomness?: number;
  /** A thin ring expanding from the point. */
  ring?: boolean;
}

const MAX_BURSTS = 16;
const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const smoothstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const live = new Set<HTMLCanvasElement>();

/** Sparks fly out of (x, y), in viewport pixels. Nothing when motion is reduced. */
export function spark(x: number, y: number, options: SparkOptions = {}) {
  if (motionReduced() || typeof document === "undefined") return;
  const { colors = ["#ffffff"], count = 8, size = 10, width = 2, radius = 22, duration = 450, randomness = 0.2, ring = false } = options;
  const reach = radius * (1 + 0.35 * randomness) + size * (1 + 0.4 * randomness) + width * 2 + 6;
  const left = Math.max(x - reach, 0);
  const top = Math.max(y - reach, 0);
  const right = Math.min(x + reach, window.innerWidth);
  const bottom = Math.min(y + reach, window.innerHeight);
  if (right - left < 1 || bottom - top < 1) return;

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.ceil((right - left) * ratio);
  canvas.height = Math.ceil((bottom - top) * ratio);
  canvas.className = "click-spark";
  canvas.setAttribute("aria-hidden", "true");
  Object.assign(canvas.style, {
    position: "fixed", left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px`,
    zIndex: "2000", pointerEvents: "none",
  });
  document.body.appendChild(canvas);
  live.add(canvas);
  // Too many at once (a burst of clicks): the oldest goes.
  if (live.size > MAX_BURSTS) { const oldest = live.values().next().value!; oldest.remove(); live.delete(oldest); }

  const step = (Math.PI * 2) / count;
  const offset = Math.floor(Math.random() * colors.length);
  const sparks = Array.from({ length: count }, (_, i) => ({
    angle: -Math.PI / 2 + step * i + (Math.random() - 0.5) * randomness * step * 0.9,
    reach: 1 + (Math.random() - 0.5) * 0.7 * randomness,
    scale: 1 + (Math.random() - 0.5) * 0.8 * randomness,
    life: 1 + (Math.random() - 0.5) * 0.5 * randomness,
    color: colors[(i + offset) % colors.length],
  }));
  const start = performance.now();

  const frame = (now: number) => {
    if (!canvas.isConnected) return;
    const elapsed = now - start;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(ratio, 0, 0, ratio, -left * ratio, -top * ratio);
    ctx.lineCap = "round";
    let alive = false;
    if (ring) {
      const p = elapsed / (duration * 0.8);
      if (p < 1) {
        alive = true;
        ctx.globalAlpha = Math.pow(1 - p, 2) * 0.7;
        ctx.strokeStyle = sparks[0].color;
        ctx.lineWidth = Math.max(0.5, width * (1 - p) * 0.9);
        ctx.beginPath();
        ctx.arc(x, y, 2 + radius * 0.6 * easeOut(p), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    for (const s of sparks) {
      const p = elapsed / (duration * s.life);
      if (p >= 1) continue;
      alive = true;
      const distance = radius * s.reach * easeOut(p);
      const length = Math.max(0.01, size * s.scale * Math.pow(1 - p, 1.6));
      const cos = Math.cos(s.angle);
      const sin = Math.sin(s.angle);
      ctx.globalAlpha = 1 - smoothstep(0.55, 1, p);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = width * s.scale;
      ctx.beginPath();
      ctx.moveTo(x + cos * distance, y + sin * distance);
      ctx.lineTo(x + cos * (distance + length), y + sin * (distance + length));
      ctx.stroke();
    }
    if (alive) requestAnimationFrame(frame);
    else { canvas.remove(); live.delete(canvas); }
  };
  requestAnimationFrame(frame);
}

/** Sparks from the middle of `el`, in the theme's brand colors. */
export function sparkFrom(el: Element, options: SparkOptions = {}) {
  const box = el.getBoundingClientRect();
  const css = getComputedStyle(document.documentElement);
  const colors = ["--brand", "--brand-text"].map(name => css.getPropertyValue(name).trim()).filter(Boolean);
  spark(box.left + box.width / 2, box.top + box.height / 2, { colors: colors.length ? colors : undefined, ...options });
}
