import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setAnimations } from "@/lib/motion";
import { spark } from "./spark";

const canvases = () => document.querySelectorAll<HTMLCanvasElement>("canvas.click-spark");

/** A 2D context that only records what is drawn. */
function fakeContext() {
  const ctx = {
    setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), arc: vi.fn(),
    globalAlpha: 1, strokeStyle: "", lineWidth: 1, lineCap: "butt",
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  return ctx;
}

describe("spark", () => {
  afterEach(() => { setAnimations(true); vi.restoreAllMocks(); canvases().forEach(canvas => canvas.remove()); });

  it("draws a burst on a canvas over the page, then removes it", async () => {
    const ctx = fakeContext();
    spark(100, 100, { colors: ["#d4f542"], count: 6, duration: 80, ring: true });
    const [canvas] = canvases();
    expect(canvas).toHaveAttribute("aria-hidden", "true");
    expect(canvas.style.position).toBe("fixed");
    expect(canvas.style.pointerEvents).toBe("none");
    await waitFor(() => expect(ctx.stroke).toHaveBeenCalled(), { timeout: 5000 });
    // Six sparks and the ring each frame.
    expect(ctx.moveTo.mock.calls.length).toBeGreaterThanOrEqual(6);
    expect(ctx.arc).toHaveBeenCalled();
    // Frames come slowly on a busy machine.
    await waitFor(() => expect(canvases()).toHaveLength(0), { timeout: 5000 });
  });

  it("doesn't fly with the app's animations off", () => {
    fakeContext();
    setAnimations(false);
    spark(100, 100);
    expect(canvases()).toHaveLength(0);
  });
});
