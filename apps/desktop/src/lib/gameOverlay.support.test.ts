import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
  Channel: class {},
}));
vi.mock("@tauri-apps/api/core", () => tauri);

const userAgent = (value: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(value);

describe("gameOverlay.supported", () => {
  beforeEach(() => {
    vi.resetModules();
    tauri.invoke.mockReset();
    tauri.isTauri.mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("is on in the Windows app without asking", async () => {
    userAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/140.0");
    const { gameOverlay } = await import("./gameOverlay");
    expect(gameOverlay.supported()).toBe(true);
    gameOverlay.onSupport(() => {})();
    expect(tauri.invoke).not.toHaveBeenCalled();
  });

  it("asks the Linux app once, and tells who follows it", async () => {
    userAgent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15");
    tauri.invoke.mockResolvedValue(true);
    const { gameOverlay } = await import("./gameOverlay");
    expect(gameOverlay.supported()).toBe(false);
    const listener = vi.fn();
    const stop = gameOverlay.onSupport(listener);
    gameOverlay.onSupport(() => {});
    await vi.waitFor(() => expect(listener).toHaveBeenCalled());
    expect(gameOverlay.supported()).toBe(true);
    expect(tauri.invoke).toHaveBeenCalledTimes(1);
    expect(tauri.invoke).toHaveBeenCalledWith("game_overlay_supported");
    stop();
  });

  it("stays off on Linux desktops without it, or when the app can't answer", async () => {
    userAgent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15");
    tauri.invoke.mockRejectedValue(new Error("no command"));
    const { gameOverlay } = await import("./gameOverlay");
    const listener = vi.fn();
    gameOverlay.onSupport(listener);
    await vi.waitFor(() => expect(listener).toHaveBeenCalled());
    expect(gameOverlay.supported()).toBe(false);
  });

  it("is off in the browser", async () => {
    tauri.isTauri.mockReturnValue(false);
    userAgent("Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0");
    const { gameOverlay } = await import("./gameOverlay");
    gameOverlay.onSupport(() => {});
    expect(gameOverlay.supported()).toBe(false);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
});
