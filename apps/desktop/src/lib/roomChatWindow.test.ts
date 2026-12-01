import { describe, expect, it } from "vitest";
import { roomChatHash, roomChatTarget } from "./roomChatWindow";

const server = "0b9f6c4e-8a1d-4f2e-9c3b-7d5e6f708192";
const channel = "6f1c2d3e-4b5a-4c6d-8e7f-901a2b3c4d5e";

describe("roomChatTarget", () => {
  it("reads the room from the window's hash", () => {
    expect(roomChatTarget(`#room-chat/${server}/${channel}`)).toEqual({ serverId: server, channelId: channel });
    expect(roomChatTarget(`#room-chat/${server.toUpperCase()}/${channel}`)).toEqual({ serverId: server, channelId: channel });
    expect(roomChatTarget(roomChatHash({ serverId: server, channelId: channel }))).toEqual({ serverId: server, channelId: channel });
  });

  it("is null for the main window and anything malformed", () => {
    expect(roomChatTarget("")).toBeNull();
    expect(roomChatTarget("#overlay")).toBeNull();
    expect(roomChatTarget(`#room-chat/${server}`)).toBeNull();
    expect(roomChatTarget(`#room-chat/${server}/${channel}/extra`)).toBeNull();
    expect(roomChatTarget(`#room-chat/${server}/not-a-uuid`)).toBeNull();
    expect(roomChatTarget(`#room-chat/../${channel}`)).toBeNull();
  });
});
