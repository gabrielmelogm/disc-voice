import { useEffect, useRef } from "react";
import type { Channel, ChosenStatus, RealtimeEvent, User } from "@noxxie/shared";
import { mentionText } from "@/lib/mentions";
import type { Realtime } from "@/lib/realtime";
import type { VoiceState } from "@/lib/voice";
import { notifications } from "@/locales/notifications";
import { notificationPrefs, playNotificationSound, playVoiceConnectSound, showDesktopNotification, type NotificationTarget } from "@/lib/notifications";

const PREVIEW_LENGTH = 100;

function preview(content: string) {
  const text = content.replace(/\s+/g, " ").trim();
  return text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH - 1)}…` : text;
}

function focused() {
  return typeof document.hasFocus === "function" ? document.hasFocus() : true;
}

/**
 * Where a click on a message's OS notification goes: the conversation, or the server's
 * text channel. A call room's chat has none (the room is only open during the call).
 */
function messageTarget(event: Extract<RealtimeEvent, { type: "message.created" }>): NotificationTarget | undefined {
  const { message } = event;
  if (event.channelType === "voice") return undefined;
  if (!event.serverId) return { kind: "dm", channelId: message.channelId, messageId: message.id };
  return { kind: "channel", serverId: event.serverId, channelId: message.channelId, messageId: message.id };
}

/** Title of a message's OS notification: the author, plus where it was posted unless it is a direct message. */
function messageTitle(event: Extract<RealtimeEvent, { type: "message.created" }>, channels: Channel[]) {
  const { message } = event;
  const known = channels.find(c => c.id === message.channelId);
  const author = message.author.name;
  if (event.channelType === "voice") return notifications.t("messageInRoomChat", { author, room: event.channelName ?? known?.name ?? notifications.t("roomFallback") });
  const channel = event.channelName ?? (known?.type === "text" ? known.name : undefined);
  if (!channel) return author;
  return event.serverName ? notifications.t("messageInServerChannel", { author, channel, server: event.serverName }) : notifications.t("messageInChannel", { author, channel });
}

/**
 * Plays the notification sound (and shows an OS notification in the background) when
 * someone else sends us a direct message or posts in a text channel of any of our servers
 * (or in the room chat of the call we are in), or enters a voice room of them while we are not in a call. In a call, someone connecting
 * to ours plays a cue with no notification. "Do not disturb" silences all but that cue.
 */
export function useNotifications({ realtime, user, status, voiceState, viewingChannelId, channels }: {
  realtime: Realtime;
  user: User;
  status: ChosenStatus;
  voiceState: Pick<VoiceState, "channel" | "deafened">;
  /** Text channel or conversation on screen, if any: its messages need no alert while the window has focus. */
  viewingChannelId: string | null;
  /** Channels of the server on screen: name messages that arrive without one. */
  channels: Channel[];
}) {
  const latest = useRef({ user, status, voiceState, viewingChannelId, channels });
  latest.current = { user, status, voiceState, viewingChannelId, channels };

  useEffect(() => realtime.onEvent((event: RealtimeEvent) => {
    const { user, status, voiceState, viewingChannelId, channels } = latest.current;
    const prefs = notificationPrefs();
    const quiet = status === "dnd";

    if (event.type === "message.created") {
      const { message } = event;
      // System notices (someone left the server) show in the chat only.
      if (quiet || message.author.id === user.id || message.kind) return;
      // A voice room's chat only concerns who is in that call.
      if (event.channelType === "voice" && voiceState.channel?.id !== message.channelId) return;
      const background = !focused();
      if (!background && message.channelId === viewingChannelId) return;
      if (prefs.messageSounds) playNotificationSound();
      if (background && prefs.desktop) {
        void showDesktopNotification(messageTitle(event, channels), preview(mentionText(message.content, message.mentions)), message.author.name, messageTarget(event));
      }
      return;
    }

    if (event.type === "voice.member.joined") {
      if (event.user.id === user.id || !prefs.voiceJoin) return;
      const call = voiceState.channel;
      if (call) {
        // In a call: only a cue for who connects to ours, no OS notification; other rooms would only interrupt.
        if (event.channelId === call.id && !voiceState.deafened) playVoiceConnectSound();
        return;
      }
      if (quiet) return;
      playNotificationSound();
      if (!focused() && prefs.desktop) {
        void showDesktopNotification(notifications.t("joinedVoice", { name: event.user.name, channel: event.channelName }), event.serverName, event.user.name);
      }
    }
  }), [realtime]);
}
