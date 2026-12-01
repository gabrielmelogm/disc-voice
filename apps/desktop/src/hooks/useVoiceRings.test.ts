import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChosenStatus, RealtimeCommand, RealtimeEvent, User } from "@noxxie/shared";
import type { Realtime } from "@/lib/realtime";
import { useVoiceRings } from "./useVoiceRings";

const lib = vi.hoisted(() => ({
  prefs: { desktop: true, messageSounds: true, voiceJoin: true },
  playNotificationSound: vi.fn(),
  showDesktopNotification: vi.fn(async () => {}),
}));
vi.mock("@/lib/notifications", () => ({
  notificationPrefs: () => lib.prefs,
  playNotificationSound: lib.playNotificationSound,
  showDesktopNotification: lib.showDesktopNotification,
}));

const me: User = { id: "me", email: "eu@example.com", name: "Eu" };
const ana: User = { id: "ana", email: "", name: "Ana" };
const ring = (caller = ana): RealtimeEvent => ({
  type: "voice.ring", caller, serverId: "s1", serverName: "Estúdio", channelId: "v1", channelName: "Sala", expiresInMs: 30_000,
});
const ended = (caller: User, user: User, reason: "accepted" | "declined" | "timeout" | "cancelled"): RealtimeEvent =>
  ({ type: "voice.ring.ended", caller, user, channelId: "v1", reason });

function setup({ status = "online" as ChosenStatus, offline = false } = {}) {
  let listener: (event: RealtimeEvent) => void = () => {};
  const sent: RealtimeCommand[] = [];
  const realtime = {
    onEvent: (fn: typeof listener) => { listener = fn; return () => {}; },
    send: (command: RealtimeCommand) => {
      if (offline) throw new Error("A conexão em tempo real está indisponível.");
      sent.push(command);
    },
  } as unknown as Realtime;
  const hook = renderHook(() => useVoiceRings({ realtime, connected: true, user: me, status }));
  return { hook, sent, emit: (event: RealtimeEvent) => act(() => listener(event)) };
}

describe("useVoiceRings", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
  });
  afterEach(() => vi.useRealTimers());

  it("rings for an incoming call until it is declined", () => {
    const { hook, sent, emit } = setup();
    emit(ring());
    expect(hook.result.current.incoming).toHaveLength(1);
    expect(lib.showDesktopNotification).toHaveBeenCalledWith("Ana está chamando você", "Entrar em Sala · Estúdio", "Ana");
    expect(lib.playNotificationSound).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(2_500); });
    expect(lib.playNotificationSound).toHaveBeenCalledTimes(2);
    act(() => hook.result.current.decline(hook.result.current.incoming[0]));
    expect(sent).toEqual([{ type: "voice.ring.decline", callerId: "ana" }]);
    expect(hook.result.current.incoming).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(lib.playNotificationSound).toHaveBeenCalledTimes(2);
  });

  it("stops ringing when the call ends elsewhere, and forgets a lost end", () => {
    const { hook, emit } = setup();
    emit(ring());
    emit(ended(ana, me, "cancelled"));
    expect(hook.result.current.incoming).toHaveLength(0);
    emit(ring());
    act(() => { vi.advanceTimersByTime(33_000); });
    expect(hook.result.current.incoming).toHaveLength(0);
  });

  it("shows the call without sound or notification in Não perturbe", () => {
    const { hook, emit } = setup({ status: "dnd" });
    emit(ring());
    expect(hook.result.current.incoming).toHaveLength(1);
    expect(lib.playNotificationSound).not.toHaveBeenCalled();
    expect(lib.showDesktopNotification).not.toHaveBeenCalled();
  });

  it("tells the caller what happened to their call", () => {
    const { hook, sent, emit } = setup();
    act(() => hook.result.current.call(ana));
    expect(sent).toEqual([{ type: "voice.ring", userId: "ana" }]);
    emit({ type: "voice.ring.started", user: ana, channelId: "v1" });
    expect(hook.result.current.notice).toEqual({ text: "Chamando Ana…", error: false });
    emit(ended(me, ana, "declined"));
    expect(hook.result.current.notice?.text).toBe("Ana recusou a chamada.");
    emit(ended(me, ana, "timeout"));
    expect(hook.result.current.notice?.text).toBe("Ana não atendeu.");
    emit({ type: "error", operation: "voice.ring", message: "Essa pessoa não tem acesso a esta sala." });
    expect(hook.result.current.notice).toEqual({ text: "Essa pessoa não tem acesso a esta sala.", error: true });
    act(() => { vi.advanceTimersByTime(4_000); });
    expect(hook.result.current.notice).toBeNull();
    // Its own call never rings for the caller.
    emit(ring(me));
    expect(hook.result.current.incoming).toHaveLength(0);
  });

  it("says so when it cannot call while offline", () => {
    const { hook } = setup({ offline: true });
    act(() => hook.result.current.call(ana));
    expect(hook.result.current.notice?.error).toBe(true);
  });
});
