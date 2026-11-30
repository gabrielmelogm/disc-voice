import { useEffect, useState } from "react";
import type { ChatMessage } from "@disc-voice/shared";
import { api, message } from "@/lib/api";
import type { Realtime } from "@/lib/realtime";

/** Most recently pinned first. */
function byPinned(a: ChatMessage, b: ChatMessage) {
  return (b.pinnedAt || "").localeCompare(a.pinnedAt || "") || (BigInt(b.id) > BigInt(a.id) ? 1 : -1);
}

/**
 * The pinned messages of a channel. Loaded on each (re)connection or channel
 * switch, then kept current by message events.
 */
export function usePins(realtime: Realtime, revision: number, channelId: string | null) {
  const [pins, setPins] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => { setPins([]); setError(""); }, [channelId]);

  useEffect(() => {
    if (!channelId || !revision) return;
    const controller = new AbortController();
    setLoading(true);
    void api.pins(channelId, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setPins(result); setError(""); } })
      .catch(cause => { if (!controller.signal.aborted) setError(message(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [channelId, revision, reload]);

  useEffect(() => realtime.onEvent(event => {
    if (event.type === "message.updated" && event.message.channelId === channelId) {
      const updated = event.message;
      setPins(current => {
        const rest = current.filter(item => item.id !== updated.id);
        return updated.pinnedAt ? [...rest, updated].sort(byPinned) : rest.length === current.length ? current : rest;
      });
    }
    if (event.type === "message.deleted" && event.channelId === channelId) {
      setPins(current => current.some(item => item.id === event.messageId) ? current.filter(item => item.id !== event.messageId) : current);
    }
    if (event.type === "message.reactions" && event.channelId === channelId) {
      setPins(current => current.some(item => item.id === event.messageId)
        ? current.map(item => item.id === event.messageId ? { ...item, reactions: event.reactions } : item) : current);
    }
    if (event.type === "user.updated") {
      setPins(current => current.some(item => item.author.id === event.user.id)
        ? current.map(item => item.author.id === event.user.id ? { ...item, author: event.user } : item) : current);
    }
  }), [realtime, channelId]);

  /** Applies the API's answer right away, before the live event arrives. */
  const apply = (saved: ChatMessage) => setPins(current => {
    const rest = current.filter(item => item.id !== saved.id);
    return saved.pinnedAt ? [...rest, saved].sort(byPinned) : rest;
  });

  return { pins, loading, error, retry: () => setReload(n => n + 1), apply };
}

export type PinsState = ReturnType<typeof usePins>;
