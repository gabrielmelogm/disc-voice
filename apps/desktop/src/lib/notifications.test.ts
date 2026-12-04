import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ isTauri: vi.fn(() => false), invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined) }));
const plugin = vi.hoisted(() => ({
  isPermissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(async () => "granted"),
  sendNotification: vi.fn(),
}));
const events = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
  unlisten: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => tauri);
vi.mock("@tauri-apps/plugin-notification", () => plugin);
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    events.handlers.set(name, handler);
    return events.unlisten;
  }),
}));

const SERVER = "0b9f3c1e-6d2a-4f5b-9c8e-1a2b3c4d5e6f";
const CHANNEL = "7e1d2c3b-4a59-4687-9a0b-c1d2e3f40516";

/** Sounds start once the platform check resolves. */
const flush = () => new Promise(resolve => setTimeout(resolve));

async function load() {
  vi.resetModules();
  return import("./notifications");
}

describe("notifications", () => {
  beforeEach(() => {
    // Node's own localStorage global can shadow jsdom's, so use an in-memory one.
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => store.clear(),
    });
    vi.clearAllMocks();
    tauri.isTauri.mockReturnValue(false);
  });

  it("turns every alert on by default and persists changes", async () => {
    const first = await load();
    expect(first.notificationPrefs()).toEqual({ desktop: true, messageSounds: true, voiceJoin: true });
    first.setNotificationPrefs({ voiceJoin: false });
    const second = await load();
    expect(second.notificationPrefs()).toEqual({ desktop: true, messageSounds: true, voiceJoin: false });
  });

  it("ignores a corrupt saved value", async () => {
    localStorage.setItem("noxxie.notifications", "{nope");
    const { notificationPrefs } = await load();
    expect(notificationPrefs().messageSounds).toBe(true);
  });

  it("plays the sound once per burst", async () => {
    const play = vi.fn(() => Promise.resolve());
    const Audio = vi.fn(function (this: Record<string, unknown>, src: string) { Object.assign(this, { src, play, currentTime: 5 }); });
    vi.stubGlobal("Audio", Audio);
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    const { playNotificationSound } = await load();
    playNotificationSound();
    playNotificationSound();
    await flush();
    expect(play).toHaveBeenCalledTimes(1);
    expect(Audio).toHaveBeenCalledWith("/songs/notification.mp3");
    now.mockReturnValue(11_000);
    playNotificationSound();
    await flush();
    expect(play).toHaveBeenCalledTimes(2);
    expect(Audio).toHaveBeenCalledTimes(1);
    now.mockRestore();
  });

  it("plays the call connect cue on its own, not throttled by the notification sound", async () => {
    const play = vi.fn(() => Promise.resolve());
    const Audio = vi.fn(function (this: Record<string, unknown>, src: string) { Object.assign(this, { src, play, currentTime: 0 }); });
    vi.stubGlobal("Audio", Audio);
    const { playNotificationSound, playVoiceConnectSound } = await load();
    playNotificationSound();
    playVoiceConnectSound();
    await flush();
    expect(Audio).toHaveBeenCalledWith("/songs/user-voicecall-connect.mp3");
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("answers every mute, screen share and leave click with its cue, with no throttle", async () => {
    const play = vi.fn(() => Promise.resolve());
    const Audio = vi.fn(function (this: Record<string, unknown>, src: string) { Object.assign(this, { src, play, currentTime: 0 }); });
    vi.stubGlobal("Audio", Audio);
    vi.spyOn(Date, "now").mockReturnValue(10_000);
    const { playMicSound, playScreenSound } = await load();
    playMicSound();
    playMicSound();
    await flush();
    expect(Audio).toHaveBeenCalledWith("/songs/mic-control-notification.mp3");
    expect(Audio).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(2);
    playScreenSound();
    playScreenSound();
    await flush();
    expect(Audio).toHaveBeenCalledWith("/songs/share-media-voicecall-notification.mp3");
    expect(play).toHaveBeenCalledTimes(4);
    const { playLeaveSound } = await import("./notifications");
    playLeaveSound();
    await flush();
    expect(Audio).toHaveBeenCalledWith("/songs/notification-beep.mp3");
    vi.mocked(Date.now).mockRestore();
  });

  it("plays the sounds natively where the webview cannot (Linux), on the chosen output", async () => {
    const Audio = vi.fn();
    vi.stubGlobal("Audio", Audio);
    tauri.isTauri.mockReturnValue(true);
    tauri.invoke.mockImplementation(async (command: unknown) => command === "sound_native" ? true : undefined);
    localStorage.setItem("noxxie.voice.output", "alsa_output.usb");
    const { playMicSound, playNotificationSound } = await load();
    playMicSound();
    playMicSound();
    playNotificationSound();
    await flush();
    expect(tauri.invoke).toHaveBeenCalledTimes(4);
    expect(tauri.invoke).toHaveBeenCalledWith("sound_native");
    expect(tauri.invoke).toHaveBeenCalledWith("play_sound", { name: "mic", output: "alsa_output.usb" });
    expect(tauri.invoke).toHaveBeenCalledWith("play_sound", { name: "notification", output: "alsa_output.usb" });
    expect(Audio).not.toHaveBeenCalled();
    tauri.invoke.mockImplementation(async () => undefined);
  });

  it("only sends OS notifications inside the desktop app, through the native command", async () => {
    const { showDesktopNotification } = await load();
    await showDesktopNotification("Amigo", "Oi");
    expect(tauri.invoke).not.toHaveBeenCalled();
    tauri.isTauri.mockReturnValue(true);
    await showDesktopNotification("Amigo", "Oi");
    expect(tauri.invoke).toHaveBeenCalledWith("show_notification", { title: "Amigo", body: "Oi", avatar: null, target: null });
    expect(plugin.sendNotification).not.toHaveBeenCalled();
  });

  it("sends where a click on the notification goes", async () => {
    tauri.isTauri.mockReturnValue(true);
    const { showDesktopNotification } = await load();
    const target = { kind: "dm", channelId: CHANNEL, messageId: "42" } as const;
    await showDesktopNotification("Amigo", "Oi", undefined, target);
    expect(tauri.invoke).toHaveBeenCalledWith("show_notification", { title: "Amigo", body: "Oi", avatar: null, target });
  });

  it("opens the target of a clicked notification until stopped", async () => {
    tauri.isTauri.mockReturnValue(true);
    events.handlers.clear();
    const { onNotificationClick } = await load();
    const open = vi.fn();
    const stop = onNotificationClick(open);
    await vi.waitFor(() => expect(events.handlers.has("notification-clicked")).toBe(true));
    const clicked = events.handlers.get("notification-clicked")!;
    clicked({ payload: { kind: "channel", serverId: SERVER, channelId: CHANNEL, messageId: "7" } });
    clicked({ payload: { kind: "dm", channelId: CHANNEL, messageId: "8" } });
    expect(open).toHaveBeenNthCalledWith(1, { kind: "channel", serverId: SERVER, channelId: CHANNEL, messageId: "7" });
    expect(open).toHaveBeenNthCalledWith(2, { kind: "dm", channelId: CHANNEL, messageId: "8" });
    stop();
    await vi.waitFor(() => expect(events.unlisten).toHaveBeenCalledOnce());
  });

  it("ignores clicked targets that are not well formed", async () => {
    tauri.isTauri.mockReturnValue(true);
    events.handlers.clear();
    const { onNotificationClick } = await load();
    const open = vi.fn();
    onNotificationClick(open);
    await vi.waitFor(() => expect(events.handlers.has("notification-clicked")).toBe(true));
    const clicked = events.handlers.get("notification-clicked")!;
    for (const payload of [
      null, "dm",
      { kind: "file", channelId: CHANNEL, messageId: "1" },
      { kind: "dm", channelId: "../x", messageId: "1" },
      { kind: "dm", channelId: CHANNEL, messageId: "1\"] *" },
      { kind: "dm", channelId: CHANNEL, messageId: "0" },
      { kind: "dm", channelId: CHANNEL, messageId: 1 },
      { kind: "channel", channelId: CHANNEL, messageId: "1" },
      { kind: "channel", serverId: "server-1", channelId: CHANNEL, messageId: "1" },
    ]) clicked({ payload });
    expect(open).not.toHaveBeenCalled();
  });

  it("listens for no clicks outside the desktop app", async () => {
    events.handlers.clear();
    const { onNotificationClick } = await load();
    onNotificationClick(vi.fn())();
    expect(events.handlers.size).toBe(0);
  });

  it("sends the sender's avatar along", async () => {
    tauri.isTauri.mockReturnValue(true);
    const notifications = await load();
    const context = { beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), fillText: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback =>
      callback({ arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer } as Blob));
    await notifications.showDesktopNotification("Gabriel Melo em #main", "Oi", "Gabriel Melo");
    expect(context.fillText).toHaveBeenCalledWith("GM", 64, expect.any(Number));
    expect(tauri.invoke).toHaveBeenCalledWith("show_notification", {
      title: "Gabriel Melo em #main", body: "Oi", avatar: { key: "47-4d-d4f542", png: [137, 80, 78, 71] }, target: null,
    });
  });

  it("falls back to the plugin when the native command fails", async () => {
    tauri.isTauri.mockReturnValue(true);
    tauri.invoke.mockRejectedValueOnce(new Error("sem comando"));
    const { showDesktopNotification } = await load();
    await showDesktopNotification("Amigo", "Oi");
    expect(plugin.sendNotification).toHaveBeenCalledWith({ title: "Amigo", body: "Oi" });
  });

  it("skips OS notifications when permission is denied", async () => {
    tauri.isTauri.mockReturnValue(true);
    plugin.isPermissionGranted.mockResolvedValueOnce(false);
    plugin.requestPermission.mockResolvedValueOnce("denied");
    const { showDesktopNotification } = await load();
    await showDesktopNotification("Amigo", "Oi");
    expect(tauri.invoke).not.toHaveBeenCalled();
    expect(plugin.sendNotification).not.toHaveBeenCalled();
  });
});
