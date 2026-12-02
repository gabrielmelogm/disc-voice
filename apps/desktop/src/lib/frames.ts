import { errorMessage } from "./audio";

/** How long to wait before pulling again when no frame arrived. */
const IDLE_DELAY_MS = 50;

export interface FramePump {
  /** A pull failed: the capture ended. No more pulls follow. */
  onError: (message: string) => void;
  /** Called after every pull, with or without a frame. */
  onPull?: () => void;
  /** Called after a frame was drawn, with the frame's own size (the canvas may be smaller). */
  onFrame?: (width: number, height: number) => void;
}

export interface FramePumpOptions {
  /**
   * Draws at the size the canvas is shown at (its box, in device pixels,
   * following its `object-fit`), never larger than the frame. Without it the
   * canvas takes each frame's size, as a captured stream needs.
   */
  fit?: boolean;
  /**
   * Pulls only while the page is painted: not while the window is minimized
   * or in the tray. Picture-in-picture keeps the window painted.
   */
  onlyWhilePainted?: boolean;
  /** Draws at most this many frames a second; the ones between are skipped. */
  maxFps?: number;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Resolves on the page's next paint. On Wayland a minimized window stays
 * "visible" to the page (the compositor does not tell it), but it gets no
 * more frames: animation frames stop, and so does this. They stop in a
 * hidden page too. Without them (tests), waits for the page to be visible.
 */
function nextPaint(): Promise<void> {
  if (typeof requestAnimationFrame === "function") return new Promise(resolve => requestAnimationFrame(() => resolve()));
  if (typeof document === "undefined" || document.visibilityState !== "hidden") return Promise.resolve();
  return new Promise(resolve => {
    const shown = () => {
      if (document.visibilityState === "hidden") return;
      document.removeEventListener("visibilitychange", shown);
      resolve();
    };
    document.addEventListener("visibilitychange", shown);
  });
}

/**
 * Size to draw a `width` × `height` frame at in `canvas`: its box in device
 * pixels, scaled like `object-fit` does (cover fills the box, anything else
 * fits inside it), keeping the frame's proportions and never enlarging it.
 * The canvas is shown at 100% of its box, so its own size does not change
 * the box. A box not laid out yet (0) keeps the frame's size.
 */
export function fittedSize(width: number, height: number, box: { width: number; height: number }, cover: boolean, ratio = 1) {
  const boxWidth = box.width * ratio;
  const boxHeight = box.height * ratio;
  if (!boxWidth || !boxHeight || !width || !height) return { width, height };
  const scale = Math.min(1, cover ? Math.max(boxWidth / width, boxHeight / height) : Math.min(boxWidth / width, boxHeight / height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Draws JPEG frames pulled from a native engine (camera or screen) on
 * `canvas`. Pulling one frame at a time keeps latency low: a slow page skips
 * frames instead of queueing them. An empty frame means none arrived in
 * time. Returns a function that stops pulling.
 */
export function pumpFrames(canvas: HTMLCanvasElement, pull: () => Promise<ArrayBuffer>, handlers: FramePump, options: FramePumpOptions = {}): () => void {
  const context = canvas.getContext("2d");
  let disposed = false;
  // No 2D context (e.g. tests without canvas support): nothing to draw on.
  if (!context) return () => {};

  // The box and its object-fit, measured when the layout changes rather than on every frame.
  let box = { width: 0, height: 0 };
  let cover = false;
  let observer: ResizeObserver | undefined;
  if (options.fit) {
    const measure = () => {
      box = { width: canvas.clientWidth, height: canvas.clientHeight };
      cover = getComputedStyle(canvas).objectFit === "cover";
    };
    measure();
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(measure);
      observer.observe(canvas);
    }
  }
  const minInterval = options.maxFps ? 1000 / options.maxFps : 0;
  let lastDraw = 0;

  void (async () => {
    while (!disposed) {
      if (options.onlyWhilePainted) {
        await nextPaint();
        if (disposed) return;
      }
      if (minInterval) {
        const wait = lastDraw + minInterval - performance.now();
        if (wait > 0) await sleep(wait);
        if (disposed) return;
      }
      let frame: ArrayBuffer;
      try {
        frame = await pull();
      } catch (cause) {
        if (!disposed) handlers.onError(errorMessage(cause));
        return;
      }
      if (disposed) return;
      handlers.onPull?.();
      if (!frame.byteLength) {
        await sleep(IDLE_DELAY_MS);
        continue;
      }
      try {
        const image = await createImageBitmap(new Blob([frame], { type: "image/jpeg" }));
        if (disposed) {
          image.close();
          return;
        }
        const size = options.fit
          ? fittedSize(image.width, image.height, box, cover, globalThis.devicePixelRatio || 1)
          : { width: image.width, height: image.height };
        if (canvas.width !== size.width || canvas.height !== size.height) {
          canvas.width = size.width;
          canvas.height = size.height;
        }
        if (size.width === image.width && size.height === image.height) context.drawImage(image, 0, 0);
        else context.drawImage(image, 0, 0, size.width, size.height);
        lastDraw = performance.now();
        handlers.onFrame?.(image.width, image.height);
        image.close();
      } catch {
        // A frame that fails to decode is skipped; the next one replaces it.
      }
    }
  })();

  return () => {
    disposed = true;
    observer?.disconnect();
  };
}
