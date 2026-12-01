import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, sessionToken } from "@/lib/api";
import { Realtime } from "@/lib/realtime";
import { RoomChatWindow } from "./RoomChatWindow";

const serverId = "0b9f6c4e-8a1d-4f2e-9c3b-7d5e6f708192";
const channelId = "6f1c2d3e-4b5a-4c6d-8e7f-901a2b3c4d5e";
const user = { id: "user-1", email: "amigo@example.com", name: "Amigo" };
const room = { id: channelId, serverId, name: "conversa", type: "voice" as const };

describe("RoomChatWindow", () => {
  beforeEach(() => {
    // No socket in tests: the window's own connection stays down.
    vi.spyOn(Realtime.prototype, "start").mockImplementation(() => {});
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [], hasMore: false });
    vi.spyOn(api, "members").mockResolvedValue([]);
  });
  afterEach(() => { vi.restoreAllMocks(); sessionToken.clear(); document.title = ""; });

  it("shows the room's chat with the saved session", async () => {
    sessionToken.set("token");
    vi.spyOn(api, "me").mockResolvedValue(user);
    vi.spyOn(api, "channels").mockResolvedValue([{ ...room, id: "text-1", type: "text" }, room]);
    render(<RoomChatWindow serverId={serverId} channelId={channelId} />);
    expect(await screen.findByRole("heading", { name: "conversa" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Mensagem para o chat da sala" })).toBeVisible();
    expect(api.channels).toHaveBeenCalledWith(serverId, expect.anything());
    await waitFor(() => expect(document.title).toBe("conversa · noxxie"));
  });

  it("asks to sign in when there is no session", () => {
    const me = vi.spyOn(api, "me");
    render(<RoomChatWindow serverId={serverId} channelId={channelId} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Entre no noxxie pela janela principal");
    expect(me).not.toHaveBeenCalled();
  });

  it("says the chat is gone when the room isn't in the server anymore or access is denied", async () => {
    sessionToken.set("token");
    vi.spyOn(api, "me").mockResolvedValue(user);
    vi.spyOn(api, "channels").mockResolvedValue([]);
    const first = render(<RoomChatWindow serverId={serverId} channelId={channelId} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Este chat não está mais disponível.");
    first.unmount();

    vi.spyOn(api, "channels").mockRejectedValue(new ApiError("Sem acesso", 403));
    render(<RoomChatWindow serverId={serverId} channelId={channelId} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Este chat não está mais disponível.");
  });
});
