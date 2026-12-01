import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PanelRight, Volume2 } from "lucide-react";
import type { Channel, User } from "@noxxie/shared";
import { TextChannel } from "@/features/chat/TextChannel";
import { useMembers } from "@/hooks/useMembers";
import { useRealtime } from "@/hooks/useRealtime";
import { api, ApiError, message, sessionToken } from "@/lib/api";
import type { RoomChatTarget } from "@/lib/roomChatWindow";
import { useAppearance } from "@/lib/theme";
import { setLanguagePreference, useT } from "@/i18n";
import { voice as messages } from "@/locales/voice";
import "@/App.css";
import styles from "./RoomChatWindow.module.css";

/** Closes this window (in the app, through Tauri: the page can't close its own window there). */
const closeWindow = () => { if (isTauri()) void getCurrentWindow().close(); else window.close(); };

/**
 * A voice room's chat popped out of the call into a window of its own. It signs
 * in with the saved session and keeps its own connection, so it goes on working
 * whatever the main window shows. Closing it docks the chat back next to the call.
 */
export function RoomChatWindow({ serverId, channelId }: RoomChatTarget) {
  useAppearance();
  const t = useT(messages);
  const [user, setUser] = useState<User | null>(null);
  const [channel, setChannel] = useState<Channel | null>(null);
  const [error, setError] = useState(() => sessionToken.get() ? "" : messages.t("roomChatSignedOut"));
  const realtime = useRealtime(user && channel ? serverId : null);
  const members = useMembers(realtime.client, user && channel ? realtime.revision : 0, serverId);

  useEffect(() => {
    if (!sessionToken.get()) return;
    const controller = new AbortController();
    void Promise.all([api.me(controller.signal), api.channels(serverId, controller.signal)]).then(([me, channels]) => {
      if (controller.signal.aborted) return;
      const room = channels.find(item => item.id === channelId && item.type === "voice");
      if (me.language !== undefined) setLanguagePreference(me.language);
      if (!room) { setError(messages.t("roomChatUnavailable")); return; }
      setUser(me);
      setChannel(room);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setError(cause instanceof ApiError && cause.status === 401 ? messages.t("roomChatSignedOut")
        : cause instanceof ApiError && [403, 404].includes(cause.status) ? messages.t("roomChatUnavailable") : message(cause));
    });
    return () => controller.abort();
  }, [serverId, channelId]);

  useEffect(() => {
    const expired = () => { setUser(null); setError(messages.t("roomChatSignedOut")); };
    window.addEventListener("noxxie:session-expired", expired);
    return () => window.removeEventListener("noxxie:session-expired", expired);
  }, []);

  // The room or our place in the server went away: nothing left to chat in.
  useEffect(() => realtime.client.onEvent(event => {
    const gone = (event.type === "channel.deleted" && event.channelId === channelId)
      || ((event.type === "server.deleted" || event.type === "server.banned" || event.type === "server.left") && event.serverId === serverId)
      || (event.type === "member.left" && event.serverId === serverId && event.userId === user?.id);
    if (gone) { setChannel(null); setError(messages.t("roomChatUnavailable")); realtime.client.stop(); }
    if (event.type === "channel.updated" && event.channel.id === channelId) setChannel(event.channel);
  }), [realtime.client, serverId, channelId, user?.id]);

  useEffect(() => {
    document.title = channel ? `${channel.name} · noxxie` : "noxxie";
  }, [channel]);

  if (error) return <main className="session-status"><p role="alert">{error}</p></main>;
  if (!user || !channel) return <main className="session-status" role="status">{t("roomChatLoading")}</main>;
  return <main className={styles.window} aria-label={t("callChat")}>
    <header className={styles.header}>
      <Volume2 size={18} aria-hidden="true" />
      <h1>{channel.name}</h1>
      {/* Back next to the call: the main window docks it when this one closes. */}
      <button type="button" className="icon-button small" aria-label={t("dockChat")} title={t("dockChat")} onClick={closeWindow}>
        <PanelRight size={18} />
      </button>
    </header>
    <div className={styles.chat}>
      <TextChannel key={channel.id} channel={channel} realtime={realtime.client} revision={realtime.revision} self={user}
        members={members.members.map(member => member.user)} room autoFocus />
    </div>
  </main>;
}
