import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeCommand, RealtimeEvent, ScreenInfo, User, VoiceParticipant } from "@noxxie/shared";
import { ScreenAnnotations } from "@/lib/annotations";
import { desktopDrawing, type OverlayInput, type OverlayState } from "@/lib/desktopOverlay";
import { useDesktopOverlay } from "./DesktopOverlay";

/** The app's side of Tauri: commands, and events to and from the overlay window. */
const tauri = vi.hoisted(() => ({
  invoke: vi.fn(async (command: string, _args?: unknown): Promise<unknown> => command === "overlay_show" ? true : undefined),
  emitTo: vi.fn(async (_target: string, _event: string, _payload?: unknown) => {}),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke: tauri.invoke,
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/event", async original => ({
  ...await original<typeof import("@tauri-apps/api/event")>(),
  emit: vi.fn(async () => {}),
  emitTo: tauri.emitTo,
  listen: vi.fn(async (event: string, callback: (event: { payload: unknown }) => void) => {
    tauri.listeners.set(event, callback);
    return () => { tauri.listeners.delete(event); };
  }),
}));

const me: VoiceParticipant = { peerId: "me", user: { id: "u-me", name: "Levi" } as User, muted: false, deafened: false, screen: true };
const bia: VoiceParticipant = { peerId: "bia", user: { id: "u-bia", name: "Bia Souza" } as User, muted: false, deafened: false, screen: false };
const participants = [me, bia];
/** The monitor we share, at the right of another one. */
const monitor: ScreenInfo = { source: "monitor", width: 2560, height: 1440, maxWidth: 1920, maxHeight: 1080, frameRate: 30, cursor: true, position: [2560, 0] };

/** The states the overlay received, the latest last. */
const overlayStates = () => tauri.emitTo.mock.calls.filter(([, event]) => event === "overlay-state").map(([, , payload]) => payload as OverlayState);
const latest = () => overlayStates().at(-1);
const commands = (name: string) => tauri.invoke.mock.calls.filter(([command]) => command === name).map(([, args]) => args);

function share(info: ScreenInfo | null = monitor, on = true) {
  const sent: RealtimeCommand[] = [];
  const store = new ScreenAnnotations({ send: command => { sent.push(command); } }, () => ({ channelId: "room", peerId: "me", participants }), () => "u-me");
  const hook = renderHook(props => useDesktopOverlay(store, "me", props.info, props.on, participants), { initialProps: { info, on } });
  return {
    sent, store, hook,
    /** An event from the realtime server, as the call passes it on. */
    event: (event: RealtimeEvent) => act(() => store.handle(event)),
    /** What we do on the overlay window. */
    input: (payload: OverlayInput) => act(() => tauri.listeners.get("overlay-input")?.({ payload })),
  };
}

/** Shares the monitor and waits for the overlay over it to be up. */
async function overlayUp(info: ScreenInfo = monitor) {
  const call = share(info);
  await vi.waitFor(() => expect(desktopDrawing.get().open).toBe(true));
  await vi.waitFor(() => expect(tauri.listeners.has("overlay-input")).toBe(true));
  return call;
}

describe("the overlay over the monitor we share", () => {
  beforeEach(() => {
    tauri.invoke.mockClear();
    tauri.emitTo.mockClear();
    tauri.listeners.clear();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15");
    // While we share, the app's window is minimized, behind the shared app or
    // in the tray: it gets no animation frames.
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 0));
  });
  afterEach(() => {
    act(() => desktopDrawing.set({ open: false }));
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens over that monitor and draws what it is asked for as it loads", async () => {
    await overlayUp();
    expect(commands("overlay_show")).toEqual([{ target: { x: 2560, y: 0, width: 2560, height: 1440 } }]);
    act(() => tauri.listeners.get("overlay-ready")?.({ payload: null }));
    await vi.waitFor(() => expect(latest()).toEqual({ strokes: [], cursors: [], names: { "u-me": "Levi", "u-bia": "Bia Souza" }, drawing: false }));
    expect(tauri.emitTo).toHaveBeenCalledWith("overlay", "overlay-state", expect.anything());
  });

  it("shows on our real screen where the others point, as they move, with the app's window minimized", async () => {
    const { event } = await overlayUp();
    event({ type: "screen.point", channelId: "room", screenId: "me", peerId: "bia", userId: "u-bia", at: [2_500, 5_000] });
    await vi.waitFor(() => expect(latest()?.cursors).toEqual([{ peerId: "bia", name: "Bia Souza", color: expect.stringMatching(/^#/), at: [2_500, 5_000] }]));
    // Each move a moment later follows on the overlay.
    for (const x of [3_000, 3_500, 4_000]) {
      await new Promise(resolve => setTimeout(resolve, 20));
      event({ type: "screen.point", channelId: "room", screenId: "me", peerId: "bia", userId: "u-bia", at: [x, 5_000] });
      await vi.waitFor(() => expect(latest()?.cursors[0]?.at).toEqual([x, 5_000]));
    }
    // A pointer on someone else's screen stays off ours.
    event({ type: "screen.point", channelId: "room", screenId: "bia", peerId: "x", userId: "u-x", at: [1, 1] });
    // Bia stops pointing: the pointer goes away.
    event({ type: "screen.point", channelId: "room", screenId: "me", peerId: "bia", userId: "u-bia", at: null });
    await vi.waitFor(() => expect(latest()?.cursors).toEqual([]));
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });

  it("draws the others' strokes on our real screen as they arrive, and erases them", async () => {
    const { event } = await overlayUp();
    event({ type: "screen.draw", channelId: "room", screenId: "me", stroke: { id: 7, userId: "u-bia", tool: "pen", color: "red" }, points: [[100, 100], [200, 200]] });
    await vi.waitFor(() => expect(latest()?.strokes).toEqual([{ id: 7, userId: "u-bia", tool: "pen", color: "red", points: [[100, 100], [200, 200]] }]));
    await new Promise(resolve => setTimeout(resolve, 20));
    event({ type: "screen.draw", channelId: "room", screenId: "me", stroke: { id: 7, userId: "u-bia", tool: "pen", color: "red" }, points: [[300, 300]] });
    await vi.waitFor(() => expect(latest()?.strokes[0].points).toEqual([[100, 100], [200, 200], [300, 300]]));
    expect(latest()?.names["u-bia"]).toBe("Bia Souza");
    event({ type: "screen.erase", channelId: "room", screenId: "me", userId: "u-bia", stroke: 7 });
    await vi.waitFor(() => expect(latest()?.strokes).toEqual([]));
  });

  it("lets us draw on our own screen: the overlay takes the mouse, and our strokes go to the call and back to it", async () => {
    const { sent, input } = await overlayUp();
    act(() => desktopDrawing.set({ drawing: true }));
    await vi.waitFor(() => expect(commands("overlay_interactive")).toEqual([{ interactive: true }]));
    await vi.waitFor(() => expect(latest()?.drawing).toBe(true));

    input({ type: "start", at: [1_000, 1_000], tool: "marker", color: "blue" });
    await vi.waitFor(() => expect(latest()?.strokes).toEqual([expect.objectContaining({ userId: "u-me", tool: "marker", color: "blue", points: [[1_000, 1_000]] })]));
    input({ type: "move", points: [[1_100, 1_100], [1_200, 1_200]] });
    await vi.waitFor(() => expect(latest()?.strokes[0].points).toEqual([[1_000, 1_000], [1_100, 1_100], [1_200, 1_200]]));
    input({ type: "end" });
    const drawn = sent.flatMap(c => c.type === "screen.draw" ? c.points : []);
    expect(drawn).toEqual([[1_000, 1_000], [1_100, 1_100], [1_200, 1_200]]);
    expect(sent.every(c => c.type !== "screen.draw" || c.screenId === "me")).toBe(true);

    input({ type: "undo" });
    await vi.waitFor(() => expect(latest()?.strokes).toEqual([]));
    expect(sent.at(-1)).toEqual({ type: "screen.erase", screenId: "me", stroke: expect.any(Number) });

    // "Concluir": clicks go through the overlay again.
    input({ type: "done" });
    await vi.waitFor(() => expect(commands("overlay_interactive")).toEqual([{ interactive: true }, { interactive: false }]));
    await vi.waitFor(() => expect(latest()?.drawing).toBe(false));
  });

  it("closes when the sharing stops", async () => {
    const { hook } = await overlayUp();
    hook.rerender({ info: null, on: false });
    await vi.waitFor(() => expect(commands("overlay_hide")).toHaveLength(1));
    expect(desktopDrawing.get().open).toBe(false);
  });

  it("never opens over a window, nor with the overlay turned off when sharing", async () => {
    share({ ...monitor, source: "window" });
    share(monitor, false);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(commands("overlay_show")).toEqual([]);
  });
});
