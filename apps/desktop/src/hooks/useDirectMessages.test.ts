import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, DirectConversation, RealtimeEvent, User } from "@noxxie/shared";
import { api } from "@/lib/api";
import type { Realtime } from "@/lib/realtime";
import { useDirectMessages } from "./useDirectMessages";

const person = (id: string): User => ({ id, email: `${id}@example.com`, name: id });
const empty = (id: string, startedAt: string): DirectConversation => ({
  channel: { id: `dm-${id}`, serverId: null, name: "dm", type: "dm" }, user: person(id), lastMessageId: null, startedAt,
});
const message = (id: string, from: string, createdAt: string): ChatMessage => ({
  id, channelId: `dm-${from}`, clientId: id, author: person(from), content: "oi", createdAt,
});

function realtime() {
  const listeners = new Set<(event: RealtimeEvent) => void>();
  return {
    client: { onEvent: (fn: (event: RealtimeEvent) => void) => { listeners.add(fn); return () => listeners.delete(fn); } } as unknown as Realtime,
    emit: (event: RealtimeEvent) => act(() => listeners.forEach(fn => fn(event))),
  };
}

const order = (conversations: DirectConversation[]) => conversations.map(c => c.user.id);

describe("direct conversations", () => {
  it("lists the most recent activity first, empty conversations included", async () => {
    // Levi talked yesterday; Judah's conversation was opened days ago and is still empty.
    vi.spyOn(api, "dms").mockResolvedValue([
      empty("judah", "2026-11-28T10:00:00Z"),
      { ...empty("levi", "2026-11-01T10:00:00Z"), lastMessageId: "50",
        lastMessage: { id: "50", authorId: "levi", content: "", createdAt: "2026-12-02T10:00:00Z" } },
    ]);
    const live = realtime();
    const { result } = renderHook(() => useDirectMessages(live.client, 1));
    await waitFor(() => expect(order(result.current.conversations)).toEqual(["levi", "judah"]));
  });

  it("moves the conversation that gets a message to the top, above empty ones", async () => {
    vi.spyOn(api, "dms").mockResolvedValue([
      empty("judah", "2026-12-01T10:00:00Z"),
      empty("rafa", "2026-11-30T10:00:00Z"),
      { ...empty("levi", "2026-11-01T10:00:00Z"), lastMessageId: "10",
        lastMessage: { id: "10", authorId: "levi", content: "oi", createdAt: "2026-11-02T10:00:00Z" } },
    ]);
    const live = realtime();
    const { result } = renderHook(() => useDirectMessages(live.client, 1));
    await waitFor(() => expect(order(result.current.conversations)).toEqual(["judah", "rafa", "levi"]));

    live.emit({ type: "message.created", message: message("60", "levi", "2026-12-03T10:00:00Z") });
    expect(order(result.current.conversations)).toEqual(["levi", "judah", "rafa"]);

    // A conversation opened now goes first, until another one has newer activity.
    live.emit({ type: "dm.created", conversation: empty("bia", "2026-12-03T11:00:00Z") });
    expect(order(result.current.conversations)).toEqual(["bia", "levi", "judah", "rafa"]);
    live.emit({ type: "message.created", message: message("61", "rafa", "2026-12-03T12:00:00Z") });
    expect(order(result.current.conversations)).toEqual(["rafa", "bia", "levi", "judah"]);
  });
});
