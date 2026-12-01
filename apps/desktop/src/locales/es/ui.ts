import type { Translation } from "@/i18n";
import type pt from "../pt-BR/ui";

export default {
  unread_one: "{count} mensaje sin leer",
  unread_other: "{count} mensajes sin leer",
  unreadOver99: "Más de 99 mensajes sin leer",
  live: "EN VIVO",
  minimize: "Minimizar",
  maximize: "Maximizar",
  restore: "Restaurar",
  panelWidth: "Ancho: {label}",
  resizeHint: "Arrastra para cambiar el ancho",
  statusOnline: "En línea",
  statusIdle: "Ausente",
  statusDnd: "No molestar",
  statusOffline: "Desconectado",
  hintOnline: "Pasa a ausente solo después de un rato sin uso",
  hintIdle: "Muestra que no estás cerca",
  hintDnd: "Muestra que no quieres que te interrumpan",
  people_one: "{count} persona",
  people_other: "{count} personas",
} satisfies Translation<typeof pt>;
