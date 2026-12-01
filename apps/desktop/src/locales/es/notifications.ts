import type { Translation } from "@/i18n";
import type pt from "../pt-BR/notifications";

export default {
  messageInRoomChat: "{author} en el chat de {room}",
  roomFallback: "sala",
  messageInChannel: "{author} en #{channel}",
  messageInServerChannel: "{author} en #{channel} ({server})",
  joinedVoice: "{name} entró a #{channel}",
  realtimeUnavailable: "La conexión en tiempo real no está disponible. Espera a que se reconecte.",
  trayOpen: "Abrir {app}",
  trayRecentServers: "Servidores recientes",
  trayUnmute: "Activar micrófono",
  trayMute: "Silenciar micrófono",
  trayQuit: "Salir de {app}",
  trayInCall: "En llamada",
} satisfies Translation<typeof pt>;
