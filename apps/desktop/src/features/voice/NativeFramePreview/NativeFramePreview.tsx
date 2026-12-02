import { useEffect, useRef } from "react";
import { pumpFrames } from "@/lib/frames";

const STATS_INTERVAL_MS = 1000;

/** What the preview actually receives, measured over the last second. */
export interface FrameStats {
  fps: number;
  width: number;
  height: number;
}

/**
 * Draws JPEG frames pulled from a native engine (camera or screen), at the
 * size it is shown at. While the window is not painted (minimized, in the
 * tray) it stops pulling; picture-in-picture keeps it painted, so it goes on.
 */
export function NativeFramePreview({ active, pull, label, mirrored = false, maxFps, onError, onStats }: {
  active: boolean;
  pull: () => Promise<ArrayBuffer>;
  label: string;
  mirrored?: boolean;
  /** Draws fewer frames a second (thumbnails). */
  maxFps?: number;
  onError: (message?: string) => void;
  onStats?: (stats: FrameStats) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!active || !canvas) return;
    let frames = 0;
    let size = { width: 0, height: 0 };
    let windowStart = performance.now();

    const stop = pumpFrames(canvas, pull, {
      onError,
      onFrame: (width, height) => { frames += 1; size = { width, height }; },
      onPull: () => {
        const now = performance.now();
        if (!onStats || now - windowStart < STATS_INTERVAL_MS) return;
        onStats({ fps: Math.round((frames * 1000) / (now - windowStart)), ...size });
        frames = 0;
        windowStart = now;
      },
    }, { fit: true, onlyWhilePainted: true, maxFps });

    return () => {
      stop();
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [active, pull, maxFps, onError, onStats]);

  return <canvas ref={ref} className={mirrored ? "mirrored" : ""} aria-label={label} />;
}
