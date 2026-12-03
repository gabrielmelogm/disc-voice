import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeCommand, User, VoiceParticipant } from "@noxxie/shared";
import { DRAW_EVERY_MS, MAX_BATCH, mayDraw, POINT_EVERY_MS, POINTER_TTL_MS, ScreenAnnotations, toPoint, type CallView } from "./annotations";

const person = (id: string, name = id): User => ({ id, name } as User);
const participant = (peerId: string, userId: string, extra: Partial<VoiceParticipant> = {}): VoiceParticipant =>
  ({ peerId, user: person(userId), muted: false, deafened: false, screen: false, ...extra });

describe("screen annotations", () => {
  let sent: RealtimeCommand[];
  let call: CallView;
  let store: ScreenAnnotations;
  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    call = { channelId: "room", peerId: "me-peer", participants: [participant("me-peer", "me"), participant("ana-peer", "ana", { screen: true })] };
    store = new ScreenAnnotations({ send: command => { sent.push(command); } }, () => call, () => "me");
  });
  afterEach(() => vi.useRealTimers());

  it("follows the drawings of the room, from the snapshot on joining to each piece and erase", () => {
    const stroke = { id: 1, userId: "bia", tool: "pen" as const, color: "red" as const, points: [[1, 1]] as [number, number][] };
    store.handle({ type: "voice.joined", channelId: "room", peerId: "me-peer", participants: call.participants, boards: { "ana-peer": [stroke] } });
    expect(store.getSnapshot().boards["ana-peer"]).toEqual([stroke]);

    store.handle({ type: "screen.draw", channelId: "room", screenId: "ana-peer", stroke: { id: 1, userId: "bia", tool: "pen", color: "red" }, points: [[2, 2]] });
    store.handle({ type: "screen.draw", channelId: "room", screenId: "ana-peer", stroke: { id: 2, userId: "caio", tool: "marker", color: "lime" }, points: [[5, 5]] });
    // Another room's drawings never land here.
    store.handle({ type: "screen.draw", channelId: "other", screenId: "ana-peer", stroke: { id: 3, userId: "x", tool: "pen", color: "red" }, points: [[9, 9]] });
    expect(store.getSnapshot().boards["ana-peer"].map(s => s.points)).toEqual([[[1, 1], [2, 2]], [[5, 5]]]);

    store.handle({ type: "screen.erase", channelId: "room", screenId: "ana-peer", userId: "bia", stroke: 1 });
    expect(store.getSnapshot().boards["ana-peer"].map(s => s.userId)).toEqual(["caio"]);
    store.handle({ type: "screen.erase", channelId: "room", screenId: "ana-peer", userId: null, stroke: null });
    expect(store.getSnapshot().boards["ana-peer"]).toEqual([]);
  });

  it("shows others' pointers, hides them on request or when they stop arriving, and drops them with the screen", () => {
    store.handle({ type: "screen.point", channelId: "room", screenId: "ana-peer", peerId: "bia-peer", userId: "bia", at: [100, 200] });
    expect(store.getSnapshot().pointers["ana-peer"]["bia-peer"].at).toEqual([100, 200]);
    store.handle({ type: "screen.point", channelId: "room", screenId: "ana-peer", peerId: "bia-peer", userId: "bia", at: null });
    expect(store.getSnapshot().pointers["ana-peer"]["bia-peer"]).toBeUndefined();

    store.handle({ type: "screen.point", channelId: "room", screenId: "ana-peer", peerId: "bia-peer", userId: "bia", at: [1, 1] });
    vi.advanceTimersByTime(POINTER_TTL_MS + 1_000);
    expect(store.getSnapshot().pointers["ana-peer"]["bia-peer"]).toBeUndefined();

    store.handle({ type: "screen.draw", channelId: "room", screenId: "ana-peer", stroke: { id: 1, userId: "bia", tool: "pen", color: "red" }, points: [[2, 2]] });
    call = { ...call, participants: [participant("me-peer", "me"), participant("ana-peer", "ana")] };
    store.handle({ type: "voice.participants", serverId: "s", channelId: "room", participants: call.participants });
    expect(store.getSnapshot().boards["ana-peer"]).toBeUndefined();
  });

  it("sends our pointer a few times a second and hides it when we stop", () => {
    store.point("ana-peer", [10, 10]);
    store.point("ana-peer", [20, 20]);
    vi.advanceTimersByTime(0);
    store.point("ana-peer", [30, 30]);
    store.point("ana-peer", [40, 40]);
    expect(sent).toEqual([{ type: "screen.point", screenId: "ana-peer", at: [20, 20] }]);
    vi.advanceTimersByTime(POINT_EVERY_MS);
    expect(sent.at(-1)).toEqual({ type: "screen.point", screenId: "ana-peer", at: [40, 40] });
    store.stopPointing();
    expect(sent.at(-1)).toEqual({ type: "screen.point", screenId: "ana-peer", at: null });
    expect(sent).toHaveLength(3);
  });

  it("draws a stroke in pieces, finishes it, and undoes or erases only ours", () => {
    expect(store.startStroke("ana-peer", "pen", "blue", [0, 0])).toBe(true);
    for (let i = 1; i <= MAX_BATCH + 10; i++) store.extendStroke([i, i]);
    const mine = store.getSnapshot().boards["ana-peer"][0];
    expect(mine.points).toHaveLength(MAX_BATCH + 11);
    vi.advanceTimersByTime(DRAW_EVERY_MS);
    store.endStroke();
    const pieces = sent.filter(c => c.type === "screen.draw");
    // Every piece names the same stroke, none is over the API's limit, and no point is lost.
    expect(new Set(pieces.map(c => c.type === "screen.draw" && c.stroke)).size).toBe(1);
    expect(pieces.every(c => c.type === "screen.draw" && c.points.length <= MAX_BATCH)).toBe(true);
    expect(pieces.flatMap(c => c.type === "screen.draw" ? c.points : [])).toEqual(mine.points);

    store.handle({ type: "screen.draw", channelId: "room", screenId: "ana-peer", stroke: { id: 9, userId: "bia", tool: "pen", color: "red" }, points: [[2, 2]] });
    store.undo("ana-peer");
    expect(sent.at(-1)).toEqual({ type: "screen.erase", screenId: "ana-peer", stroke: mine.id });
    expect(store.getSnapshot().boards["ana-peer"].map(s => s.userId)).toEqual(["bia"]);
    store.clearMine("ana-peer");
    expect(sent.at(-1)).toEqual({ type: "screen.erase", screenId: "ana-peer" });
    expect(store.getSnapshot().boards["ana-peer"]).toHaveLength(1);
    store.clearAll("ana-peer");
    expect(sent.at(-1)).toEqual({ type: "screen.erase", screenId: "ana-peer", all: true });
    expect(store.getSnapshot().boards["ana-peer"]).toEqual([]);
  });

  it("sends a stroke as it is drawn even when timers are late (the window in the tray, drawing on the overlay)", () => {
    // A hidden page's timers run once a second: the points must not wait for them.
    store.startStroke("ana-peer", "pen", "red", [0, 0]);
    const draws = () => sent.filter(c => c.type === "screen.draw");
    for (let i = 1; i <= 10; i++) {
      vi.setSystemTime(Date.now() + DRAW_EVERY_MS);
      store.extendStroke([i * 10, i * 10]);
    }
    // One piece per point here, as each came DRAW_EVERY_MS after the last piece, and no timer ran.
    expect(draws()).toHaveLength(10);
    expect(draws().flatMap(c => c.type === "screen.draw" ? c.points : [])).toEqual(store.getSnapshot().boards["ana-peer"][0].points.slice(0, 11));
    // Points closer together than that still go in pieces, never above the API's pace.
    store.extendStroke([500, 500]);
    store.extendStroke([600, 600]);
    expect(draws()).toHaveLength(10);
    vi.setSystemTime(Date.now() + DRAW_EVERY_MS);
    store.extendStroke([700, 700]);
    expect(draws()).toHaveLength(11);
    expect(draws().at(-1)).toMatchObject({ points: [[500, 500], [600, 600], [700, 700]] });
    store.endStroke();
    expect(draws()).toHaveLength(11);
  });

  it("takes back a stroke the server refused and shows why", () => {
    store.startStroke("ana-peer", "pen", "red", [0, 0]);
    store.handle({ type: "error", operation: "screen.draw", message: "Quem compartilha não liberou o desenho para você." });
    expect(store.getSnapshot().boards["ana-peer"]).toEqual([]);
    expect(store.getSnapshot().error).toBe("Quem compartilha não liberou o desenho para você.");
    store.extendStroke([5, 5]);
    vi.advanceTimersByTime(DRAW_EVERY_MS * 2);
    expect(sent.filter(c => c.type === "screen.draw")).toHaveLength(0);
  });

  it("collects requests to draw on our screen until we answer or the person may draw", () => {
    call = { ...call, participants: [participant("me-peer", "me", { screen: true }), participant("bia-peer", "bia")] };
    store.handle({ type: "screen.asked", channelId: "room", screenId: "me-peer", user: person("bia") });
    store.handle({ type: "screen.asked", channelId: "room", screenId: "me-peer", user: person("bia") });
    expect(store.getSnapshot().asks.map(u => u.id)).toEqual(["bia"]);
    store.allow({ mode: "chosen", allowed: ["caio"] }, "bia");
    expect(sent.at(-1)).toEqual({ type: "screen.policy", mode: "chosen", allowed: ["caio", "bia"] });
    expect(store.getSnapshot().asks).toEqual([]);

    store.handle({ type: "screen.asked", channelId: "room", screenId: "me-peer", user: person("bia") });
    const allowed = [participant("me-peer", "me", { screen: true, draw: { mode: "everyone", allowed: [] } }), participant("bia-peer", "bia")];
    store.handle({ type: "voice.participants", serverId: "s", channelId: "room", participants: allowed });
    expect(store.getSnapshot().asks).toEqual([]);
  });
});

describe("who may draw", () => {
  const sharer = (draw?: VoiceParticipant["draw"]) => participant("p", "ana", { screen: true, draw });
  it("follows the sharer's choice, and the sharer always draws", () => {
    expect(mayDraw(sharer(), "bia")).toBe(true);
    expect(mayDraw(sharer({ mode: "onlyMe", allowed: ["bia"] }), "bia")).toBe(false);
    expect(mayDraw(sharer({ mode: "onlyMe", allowed: [] }), "ana")).toBe(true);
    expect(mayDraw(sharer({ mode: "chosen", allowed: ["bia"] }), "bia")).toBe(true);
    expect(mayDraw(sharer({ mode: "chosen", allowed: ["bia"] }), "caio")).toBe(false);
    expect(mayDraw(undefined, "bia")).toBe(false);
  });

  it("keeps points on the screen", () => {
    expect(toPoint(0.5, 0.25)).toEqual([5_000, 2_500]);
    expect(toPoint(-1, 2)).toEqual([0, 10_000]);
  });
});
