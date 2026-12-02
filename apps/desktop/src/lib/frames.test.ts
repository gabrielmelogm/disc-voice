import { afterEach, describe, expect, it, vi } from "vitest";
import { fittedSize, pumpFrames } from "./frames";

describe("fittedSize", () => {
  it("fits the frame inside its box, keeping its proportions", () => {
    expect(fittedSize(1920, 1080, { width: 640, height: 640 }, false)).toEqual({ width: 640, height: 360 });
  });

  it("covers the box when the canvas is cropped to it", () => {
    expect(fittedSize(1920, 1080, { width: 188, height: 188 }, true)).toEqual({ width: 334, height: 188 });
  });

  it("counts the screen's pixel ratio", () => {
    expect(fittedSize(1920, 1080, { width: 480, height: 270 }, false, 2)).toEqual({ width: 960, height: 540 });
  });

  it("never enlarges the frame, and keeps it whole while the box has no size", () => {
    expect(fittedSize(640, 360, { width: 1920, height: 1080 }, false)).toEqual({ width: 640, height: 360 });
    expect(fittedSize(1920, 1080, { width: 0, height: 0 }, true)).toEqual({ width: 1920, height: 1080 });
  });
});

describe("pumpFrames", () => {
  afterEach(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function canvas() {
    const element = document.createElement("canvas");
    vi.spyOn(element, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as RenderingContext);
    return element;
  }

  it("pulls only when the page paints, when asked to (none while minimized)", async () => {
    // A minimized window gets no animation frames: hold them back.
    const paints: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => paints.push(callback));
    const pull = vi.fn().mockResolvedValue(new ArrayBuffer(0));
    const stop = pumpFrames(canvas(), pull, { onError: vi.fn() }, { onlyWhilePainted: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(pull).not.toHaveBeenCalled();

    paints.shift()?.(0);
    await vi.waitFor(() => expect(pull).toHaveBeenCalledOnce());
    stop();
    vi.unstubAllGlobals();
  });

  it("falls back to the page's visibility without animation frames", async () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    const pull = vi.fn().mockResolvedValue(new ArrayBuffer(0));
    const stop = pumpFrames(canvas(), pull, { onError: vi.fn() }, { onlyWhilePainted: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(pull).not.toHaveBeenCalled();

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(pull).toHaveBeenCalled());
    stop();
    vi.unstubAllGlobals();
  });

  it("keeps pulling otherwise, even hidden (a stream being sent)", async () => {
    const paints: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => paints.push(callback));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    const pull = vi.fn().mockResolvedValue(new ArrayBuffer(0));
    const stop = pumpFrames(canvas(), pull, { onError: vi.fn() });
    await vi.waitFor(() => expect(pull).toHaveBeenCalled());
    stop();
  });
});
