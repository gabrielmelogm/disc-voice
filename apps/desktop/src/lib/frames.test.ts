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
  });

  function canvas() {
    const element = document.createElement("canvas");
    vi.spyOn(element, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as RenderingContext);
    return element;
  }

  it("stops pulling while the page is hidden, when asked to", async () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    const pull = vi.fn().mockResolvedValue(new ArrayBuffer(0));
    const stop = pumpFrames(canvas(), pull, { onError: vi.fn() }, { pauseWhenHidden: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(pull).not.toHaveBeenCalled();

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(pull).toHaveBeenCalled());
    stop();
  });

  it("keeps pulling while hidden otherwise (a stream being sent)", async () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    const pull = vi.fn().mockResolvedValue(new ArrayBuffer(0));
    const stop = pumpFrames(canvas(), pull, { onError: vi.fn() });
    await vi.waitFor(() => expect(pull).toHaveBeenCalled());
    stop();
  });
});
