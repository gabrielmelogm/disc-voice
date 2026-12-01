import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/**
 * The chat of a voice room popped out of the call into a window of its own
 * (src-tauri/src/room_chat.rs in the app, a popup in the browser). The window
 * loads this same page at `#room-chat/<server>/<channel>`.
 */

const PREFIX = "#room-chat/";
const CLOSED = "room-chat-closed";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RoomChatTarget { serverId: string; channelId: string }

/** The room whose chat this page shows, when it is a popped-out chat window. */
export function roomChatTarget(hash = typeof location === "undefined" ? "" : location.hash): RoomChatTarget | null {
  if (!hash.startsWith(PREFIX)) return null;
  const [serverId, channelId, ...rest] = hash.slice(PREFIX.length).split("/");
  if (rest.length || !UUID.test(serverId ?? "") || !UUID.test(channelId ?? "")) return null;
  return { serverId: serverId.toLowerCase(), channelId: channelId.toLowerCase() };
}

export const roomChatHash = ({ serverId, channelId }: RoomChatTarget) => `${PREFIX}${serverId.toLowerCase()}/${channelId.toLowerCase()}`;

/** Rooms whose chat is in a window now, for the call screen to leave its panel out. */
let openRooms: ReadonlySet<string> = new Set();
const changes = new Set<() => void>();
function setOpen(channelId: string, open: boolean) {
  if (openRooms.has(channelId) === open) return;
  const next = new Set(openRooms);
  if (open) next.add(channelId); else next.delete(channelId);
  openRooms = next;
  changes.forEach(listener => listener());
}

/** Browser popups by channel, to focus or close them and notice when they close. */
const popups = new Map<string, Window>();
let watcher: ReturnType<typeof setInterval> | undefined;
function watchPopups() {
  if (watcher) return;
  watcher = setInterval(() => {
    for (const [channelId, popup] of popups) {
      if (!popup.closed) continue;
      popups.delete(channelId);
      setOpen(channelId, false);
    }
    if (!popups.size) { clearInterval(watcher); watcher = undefined; }
  }, 500);
}

let following: Promise<unknown> | null = null;
/** In the app, Rust says when a chat window is gone (`room_chat.rs`). */
function followClosing() {
  following ??= listen<string>(CLOSED, event => setOpen(event.payload, false)).catch(() => { following = null; });
  return following;
}

export const roomChatWindow = {
  /** Opens the room's chat window, or brings it forward when already open. Rejects when it can't open. */
  open: async (target: RoomChatTarget, title: string) => {
    const key = target.channelId.toLowerCase();
    if (isTauri()) {
      await followClosing();
      await invoke<void>("room_chat_open", { serverId: target.serverId, channelId: target.channelId, title });
      setOpen(key, true);
      return;
    }
    const existing = popups.get(key);
    if (existing && !existing.closed) { existing.focus(); return; }
    // Our own page, so no `noopener`: the handle is how we know it closed.
    const popup = window.open(`${location.pathname}${roomChatHash(target)}`, `noxxie-room-chat-${key}`, "popup,width=420,height=680");
    if (!popup) throw new Error("popup blocked");
    popups.set(key, popup);
    setOpen(key, true);
    watchPopups();
  },
  getSnapshot: () => openRooms,
  subscribe: (listener: () => void) => {
    changes.add(listener);
    return () => { changes.delete(listener); };
  },
};

/** Whether the room's chat is in a window of its own now. */
export function useRoomChatWindow(channelId: string) {
  const rooms = useSyncExternalStore(roomChatWindow.subscribe, roomChatWindow.getSnapshot);
  return rooms.has(channelId.toLowerCase());
}
