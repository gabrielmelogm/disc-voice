import type { Translation } from "@/i18n";
import type pt from "../pt-BR/notifications";

export default {
  messageInRoomChat: "{author} in the {room} chat",
  roomFallback: "room",
  messageInChannel: "{author} in #{channel}",
  messageInServerChannel: "{author} in #{channel} ({server})",
  joinedVoice: "{name} joined #{channel}",
  realtimeUnavailable: "The live connection is unavailable. Wait for it to reconnect.",
  trayOpen: "Open {app}",
  trayRecentServers: "Recent servers",
  trayUnmute: "Unmute microphone",
  trayMute: "Mute microphone",
  trayQuit: "Quit {app}",
  trayInCall: "In a call",
} satisfies Translation<typeof pt>;
