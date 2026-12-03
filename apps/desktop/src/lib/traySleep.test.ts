import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => {
  const state = { windowVisible: false };
  return {
    state,
    isTauri: vi.fn(() => true),
    invoke: vi.fn(async (command: string, ..._args: unknown[]): Promise<unknown> =>
      command === "plugin:window|is_visible" ? state.windowVisible : undefined),
  };
});
vi.mock("@tauri-apps/api/core", () => tauri);

import { holdAwake, TRAY_SLEEP_DELAY, useTraySleep } from "./traySleep";

let pageHidden = false;

/** The page shown or hidden, as WebKitGTK and WebView2 tell it. */
async function setPage(hidden: boolean) {
  pageHidden = hidden;
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

const told = () => tauri.invoke.mock.calls.filter(([command]) => command === "set_tray_asleep").map(([, args]) => args);

beforeEach(() => {
  vi.useFakeTimers();
  tauri.invoke.mockClear();
  tauri.isTauri.mockReturnValue(true);
  tauri.state.windowVisible = false;
  pageHidden = false;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => pageHidden ? "hidden" : "visible");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useTraySleep", () => {
  it("drops the interface after a while in the tray and gets it back at once", async () => {
    const { result } = renderHook(() => useTraySleep(false));
    await setPage(true);
    await advance(TRAY_SLEEP_DELAY - 1000);
    expect(result.current).toBe(false);
    await advance(1000);
    expect(result.current).toBe(true);
    // The web engine frees its caches once the dropped elements are collected.
    expect(told()).toEqual([]);
    await advance(5000);
    expect(told()).toEqual([{ asleep: true }]);

    tauri.state.windowVisible = true;
    await setPage(false);
    expect(result.current).toBe(false);
    expect(told()).toEqual([{ asleep: true }, { asleep: false }]);
  });

  it("lets go of the images of the parts it drops, and only of those", async () => {
    document.body.innerHTML = `<main data-tray-sleep=""><img id="photo" src="https://example.com/a.png" srcset="https://example.com/a2.png 2x"></main>
      <dialog open><img id="avatar" src="https://example.com/b.png"></dialog>`;
    const { result } = renderHook(() => useTraySleep(false));
    await setPage(true);
    await advance(TRAY_SLEEP_DELAY);
    expect(result.current).toBe(true);
    expect(document.getElementById("photo")!.hasAttribute("src")).toBe(false);
    expect(document.getElementById("photo")!.hasAttribute("srcset")).toBe(false);
    expect(document.getElementById("avatar")!.getAttribute("src")).toBe("https://example.com/b.png");
    document.body.innerHTML = "";
  });

  it("keeps the interface of a minimized or covered window", async () => {
    // Hidden from the page, but the window is still there (not in the tray).
    tauri.state.windowVisible = true;
    const { result } = renderHook(() => useTraySleep(false));
    await setPage(true);
    await advance(TRAY_SLEEP_DELAY * 3);
    expect(result.current).toBe(false);
    expect(told()).toEqual([]);
  });

  it("does not sleep when the window comes back before the wait ends", async () => {
    const { result } = renderHook(() => useTraySleep(false));
    await setPage(true);
    await advance(TRAY_SLEEP_DELAY / 2);
    tauri.state.windowVisible = true;
    await setPage(false);
    await advance(TRAY_SLEEP_DELAY * 2);
    expect(result.current).toBe(false);
  });

  it("stays awake in a call, and waits the whole time again after it", async () => {
    const { result, rerender } = renderHook(({ blocked }) => useTraySleep(blocked), { initialProps: { blocked: false } });
    await setPage(true);
    await advance(TRAY_SLEEP_DELAY);
    expect(result.current).toBe(true);
    rerender({ blocked: true });
    expect(result.current).toBe(false);
    await advance(TRAY_SLEEP_DELAY * 2);
    expect(result.current).toBe(false);
    rerender({ blocked: false });
    await advance(TRAY_SLEEP_DELAY - 1000);
    expect(result.current).toBe(false);
    await advance(1000);
    expect(result.current).toBe(true);
  });

  it("keeps unsent work: sleeps only after it is let go", async () => {
    const release = holdAwake();
    const { result } = renderHook(() => useTraySleep(false));
    await setPage(true);
    await advance(TRAY_SLEEP_DELAY * 2);
    expect(result.current).toBe(false);
    release();
    await advance(TRAY_SLEEP_DELAY);
    expect(result.current).toBe(true);
  });

  it("does nothing in the browser", async () => {
    tauri.isTauri.mockReturnValue(false);
    const { result } = renderHook(() => useTraySleep(false));
    await setPage(true);
    await advance(TRAY_SLEEP_DELAY * 2);
    expect(result.current).toBe(false);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
});
