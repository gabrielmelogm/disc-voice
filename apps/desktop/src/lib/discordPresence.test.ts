import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(() => Promise.resolve()),
  isTauri: vi.fn(() => true),
}));
vi.mock("@tauri-apps/api/core", () => tauri);

import { setLanguagePreference } from "@/i18n";
import { api } from "./api";
import { resetDiscordPresence, setShowCallOnDiscord, syncDiscordPresence, useDiscordCallPresence } from "./discordPresence";

const status = { enabled: true, presence: true, account: null, clientId: "123" };
const room = { channel: "Sala", server: "Amigos", startedAt: 1000 };
// What reaches Discord: the call and its first line, in the app language.
const shown = { ...room, details: "Em um canal de voz" };

beforeEach(() => {
  localStorage.clear();
  tauri.invoke.mockClear();
  tauri.isTauri.mockReturnValue(true);
  vi.restoreAllMocks();
  resetDiscordPresence();
});

describe("Discord Rich Presence", () => {
  it("shows the call once and clears it when the call ends", async () => {
    const discord = vi.spyOn(api, "discord").mockResolvedValue(status);
    syncDiscordPresence(room);
    syncDiscordPresence({ ...room });
    await waitFor(() => expect(tauri.invoke).toHaveBeenCalledTimes(1));
    expect(tauri.invoke).toHaveBeenCalledWith("discord_presence", { clientId: "123", presence: shown });
    syncDiscordPresence(null);
    await waitFor(() => expect(tauri.invoke).toHaveBeenCalledTimes(2));
    expect(tauri.invoke).toHaveBeenLastCalledWith("discord_presence", { clientId: "123", presence: null });
    // The application is loaded once.
    expect(discord).toHaveBeenCalledTimes(1);
  });

  it("respects the preference and does nothing outside the desktop app", async () => {
    vi.spyOn(api, "discord").mockResolvedValue(status);
    setShowCallOnDiscord(false);
    syncDiscordPresence(room);
    await Promise.resolve();
    expect(tauri.invoke).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("noxxie.discordPresence")!)).toEqual({ showCall: false });
    setShowCallOnDiscord(true);
    await waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith("discord_presence", { clientId: "123", presence: shown }));

    resetDiscordPresence();
    tauri.invoke.mockClear();
    tauri.isTauri.mockReturnValue(false);
    syncDiscordPresence(room);
    await Promise.resolve();
    expect(tauri.invoke).not.toHaveBeenCalled();
  });

  it("keeps the join time while in the same channel and clears on unmount", async () => {
    vi.spyOn(api, "discord").mockResolvedValue(status);
    const { rerender, unmount } = renderHook(({ call }) => useDiscordCallPresence(call), {
      initialProps: { call: { channelId: "c1", channel: "Sala", server: "Amigos" } as { channelId: string; channel: string; server: string } | null },
    });
    await waitFor(() => expect(tauri.invoke).toHaveBeenCalledTimes(1));
    const first = (tauri.invoke.mock.calls[0] as unknown[])[1] as { presence: { startedAt: number } };
    rerender({ call: { channelId: "c1", channel: "Sala", server: "Amigos" } });
    await Promise.resolve();
    expect(tauri.invoke).toHaveBeenCalledTimes(1);
    expect(first.presence.startedAt).toBeGreaterThan(0);
    unmount();
    await waitFor(() => expect(tauri.invoke).toHaveBeenLastCalledWith("discord_presence", { clientId: "123", presence: null }));
  });

  it("sends the activity again when the app language changes", async () => {
    vi.spyOn(api, "discord").mockResolvedValue(status);
    renderHook(() => useDiscordCallPresence({ channelId: "c1", channel: "Sala", server: "Amigos" }));
    await waitFor(() => expect(tauri.invoke).toHaveBeenCalledTimes(1));
    act(() => setLanguagePreference("en"));
    await waitFor(() => expect(tauri.invoke).toHaveBeenLastCalledWith("discord_presence", {
      clientId: "123", presence: expect.objectContaining({ channel: "Sala", details: "In a voice channel" }),
    }));
  });
});
