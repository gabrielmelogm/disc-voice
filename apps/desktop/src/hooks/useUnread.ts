import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReadState } from "@noxxie/shared";
import { api } from "@/lib/api";
import type { Realtime } from "@/lib/realtime";

type Reads = Record<string, ReadState>;

const newer = (a: string, b: string) => BigInt(a) > BigInt(b);

/**
 * Unread messages per text channel and conversation. The read markers live
 * in the API, so they follow the user across devices and restarts; this keeps
 * a live copy, reloaded on each (re)connection and server switch.
 */
export function useUnread(realtime: Realtime, revision: number, { userId }: { userId: string }) {
  const [reads, setReads] = useState<Reads>({});
  const [reload, setReload] = useState(0);
  /** Whether the markers were fetched once (or failed to be), so a chat can open where the user left off. */
  const [loaded, setLoaded] = useState(false);
  // Newest message seen per channel, to tell whether a read on another device covers it.
  const latest = useRef(new Map<string, string>());
  const current = useRef(reads);
  current.current = reads;

  // Not gated on the realtime connection: an open chat waits for these markers
  // to know where the user left off. Each (re)connection fetches them again, and
  // so does each server switch (`revision` goes up once the new server is watched):
  // only the watched server's messages arrive live, so the others' counts go stale.
  useEffect(() => {
    const controller = new AbortController();
    void api.reads(controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        setReads(Object.fromEntries(result.map(read => [read.channelId, read])));
        setLoaded(true);
      })
      // Badges are a nicety: keep what we have when this fails.
      .catch(() => { if (!controller.signal.aborted) setLoaded(true); });
    return () => controller.abort();
  }, [revision, reload]);

  useEffect(() => realtime.onEvent(event => {
    // A voice room's chat belongs to the call: it has no unread badge.
    if (event.type === "message.created" && event.channelType !== "voice") {
      const { message } = event;
      const seen = latest.current.get(message.channelId);
      if (!seen || newer(message.id, seen)) latest.current.set(message.channelId, message.id);
      if (message.author.id === userId) return;
      const read = current.current[message.channelId];
      // A channel we do not know yet (a new conversation): ask the API.
      if (!read) { setReload(n => n + 1); return; }
      if (!newer(message.id, read.lastReadId)) return;
      setReads(all => ({ ...all, [message.channelId]: { ...all[message.channelId], unread: Math.min(all[message.channelId].unread + 1, 100) } }));
    }
    if (event.type === "read.updated") {
      setReads(all => {
        const read = all[event.channelId];
        if (!read || !newer(event.lastReadId, read.lastReadId)) return all;
        const seen = latest.current.get(event.channelId);
        const caughtUp = !seen || !newer(seen, event.lastReadId);
        return { ...all, [event.channelId]: { ...read, lastReadId: event.lastReadId, unread: caughtUp ? 0 : read.unread } };
      });
    }
    if (event.type === "dm.created") {
      const { channel } = event.conversation;
      setReads(all => all[channel.id] ? all : { ...all, [channel.id]: { channelId: channel.id, serverId: null, lastReadId: "0", unread: 0 } });
    }
    if (event.type === "channel.created" && event.channel.type === "text") {
      const { channel } = event;
      setReads(all => all[channel.id] ? all : { ...all, [channel.id]: { channelId: channel.id, serverId: channel.serverId, lastReadId: "0", unread: 0 } });
    }
    if (event.type === "channel.deleted") {
      latest.current.delete(event.channelId);
      setReads(all => {
        if (!all[event.channelId]) return all;
        const { [event.channelId]: _, ...rest } = all;
        return rest;
      });
    }
  }), [realtime, userId]);

  /** The user saw everything up to this message; `remaining` newer ones are still unread. */
  const markRead = useCallback((channelId: string, messageId: string, remaining = 0) => {
    const read = current.current[channelId];
    if (read && !newer(messageId, read.lastReadId)) return;
    setReads(all => ({
      ...all,
      [channelId]: { channelId, serverId: all[channelId]?.serverId ?? null, lastReadId: messageId, unread: Math.min(Math.max(remaining, 0), 100) },
    }));
    // A failed marker is retried by the next read; the badge stays cleared here.
    void api.markRead(channelId, messageId).catch(() => {});
  }, []);

  const counts = useMemo(() => Object.fromEntries(Object.values(reads).map(read => [read.channelId, read.unread])), [reads]);
  const dmUnread = useMemo(() => Object.values(reads).reduce((sum, read) => read.serverId === null ? sum + read.unread : sum, 0), [reads]);

  /** Unread messages per server, for the server list. */
  const serverUnread = useMemo(() => Object.values(reads).reduce<Record<string, number>>((sums, read) => {
    if (read.serverId !== null && read.unread > 0) sums[read.serverId] = (sums[read.serverId] || 0) + read.unread;
    return sums;
  }, {}), [reads]);

  return { counts, dmUnread, serverUnread, markRead, reads, loaded };
}
