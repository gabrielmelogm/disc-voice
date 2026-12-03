import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeCommand, ScreenInfo, User, VoiceParticipant } from "@noxxie/shared";
import { ScreenAnnotations } from "./annotations";
import { desktopDrawing, OVERLAY_EVERY_MS, overlaySender, overlayTarget } from "./desktopOverlay";
import { applyOverlayInput, overlayState } from "@/features/voice/ScreenAnnotations/DesktopOverlay";

const info = (overrides: Partial<ScreenInfo>): ScreenInfo =>
  ({ source: "monitor", width: 1920, height: 1080, maxWidth: 1920, maxHeight: 1080, frameRate: 30, cursor: true, ...overrides });

describe("drawing over the shared screen", () => {
  it("draws over a monitor, where the system placed it, and never over a window", () => {
    expect(overlayTarget(info({ position: [2560, 0] }))).toEqual({ x: 2560, y: 0, width: 1920, height: 1080 });
    // Not placed by the system (Windows' picker says only the size): the app matches it to a monitor.
    expect(overlayTarget(info({}))).toEqual({ x: null, y: null, width: 1920, height: 1080 });
    expect(overlayTarget(info({ source: "unknown" }))).toEqual({ x: null, y: null, width: 1920, height: 1080 });
    expect(overlayTarget(info({ source: "window", position: [0, 0] }))).toBeUndefined();
    expect(overlayTarget(null)).toBeUndefined();
  });

  it("sends the strokes and the others' pointers on our screen, with names", () => {
    const participants = [
      { peerId: "me", user: { id: "u-me", name: "Levi" } as User, muted: false, deafened: false, screen: true },
      { peerId: "bia", user: { id: "u-bia", name: "Bia Souza" } as User, muted: false, deafened: false, screen: false },
    ] satisfies VoiceParticipant[];
    const store = new ScreenAnnotations({ send: () => {} }, () => ({ channelId: "room", peerId: "me", participants }), () => "u-me");
    store.handle({ type: "screen.draw", channelId: "room", screenId: "me", stroke: { id: 1, userId: "u-bia", tool: "pen", color: "red" }, points: [[1, 2]] });
    store.handle({ type: "screen.point", channelId: "room", screenId: "me", peerId: "bia", userId: "u-bia", at: [500, 600] });
    // Someone else's screen stays out.
    store.handle({ type: "screen.point", channelId: "room", screenId: "bia", peerId: "x", userId: "u-x", at: [1, 1] });
    const state = overlayState(store, "me", participants);
    expect(state.strokes).toHaveLength(1);
    expect(state.cursors).toEqual([expect.objectContaining({ peerId: "bia", name: "Bia Souza", at: [500, 600] })]);
    expect(state.names["u-bia"]).toBe("Bia Souza");
  });

  it("turns what we draw on our own screen into strokes of the call, until Concluir", () => {
    vi.useFakeTimers();
    const sent: RealtimeCommand[] = [];
    const participants = [{ peerId: "me", user: { id: "u-me", name: "Levi" } as User, muted: false, deafened: false, screen: true }];
    const store = new ScreenAnnotations({ send: command => { sent.push(command); } }, () => ({ channelId: "room", peerId: "me", participants }), () => "u-me");
    desktopDrawing.set({ open: true, drawing: true });

    applyOverlayInput(store, "me", { type: "start", at: [10, 10], tool: "marker", color: "blue" });
    applyOverlayInput(store, "me", { type: "move", points: [[20, 20], [30, 30]] });
    applyOverlayInput(store, "me", { type: "end" });
    expect(store.getSnapshot().boards.me[0]).toMatchObject({ tool: "marker", color: "blue", points: [[10, 10], [20, 20], [30, 30]] });
    expect(sent.filter(c => c.type === "screen.draw").flatMap(c => c.type === "screen.draw" ? c.points : [])).toEqual([[10, 10], [20, 20], [30, 30]]);
    expect(overlayState(store, "me", participants, true).drawing).toBe(true);

    // On our own screen the trash erases everyone's.
    applyOverlayInput(store, "me", { type: "clear" });
    expect(sent.at(-1)).toEqual({ type: "screen.erase", screenId: "me", all: true });
    applyOverlayInput(store, "me", { type: "done" });
    expect(desktopDrawing.get()).toEqual({ open: true, drawing: false });
    // Closing the overlay ends any drawing on it.
    desktopDrawing.set({ drawing: true });
    desktopDrawing.set({ open: false });
    expect(desktopDrawing.get()).toEqual({ open: false, drawing: false });
    vi.useRealTimers();
  });
});

describe("updates of the overlay", () => {
  // The main window is minimized or in the tray while we share: no animation
  // frames there, and a hidden page's timers run only once a second.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.stubGlobal("requestAnimationFrame", () => 0);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const tick = () => Promise.resolve();

  it("sends the first change right away, once for a burst, without animation frames", async () => {
    const send = vi.fn();
    const sender = overlaySender(send);
    sender.schedule();
    sender.schedule();
    sender.schedule();
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("holds a change made too soon for a timer, or sends it with the next change once on time", async () => {
    const send = vi.fn();
    const sender = overlaySender(send);
    sender.schedule();
    await tick();
    sender.schedule();
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(OVERLAY_EVERY_MS);
    expect(send).toHaveBeenCalledTimes(2);

    // The timer is late (a hidden page): the next change on time goes now and replaces it.
    sender.schedule();
    await tick();
    expect(send).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + OVERLAY_EVERY_MS);
    sender.schedule();
    await tick();
    expect(send).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(1_000);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("sends nothing once stopped", async () => {
    const send = vi.fn();
    const sender = overlaySender(send);
    sender.schedule();
    await tick();
    sender.schedule();
    sender.stop();
    await tick();
    vi.advanceTimersByTime(1_000);
    sender.schedule();
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
