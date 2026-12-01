import { describe, expect, it } from "vitest";
import type { ScreenInfo, User, VoiceParticipant } from "@noxxie/shared";
import { ScreenAnnotations } from "./annotations";
import { overlayTarget } from "./desktopOverlay";
import { overlayState } from "@/features/voice/ScreenAnnotations/DesktopOverlay";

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
});
