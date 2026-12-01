import type { Translation } from "@/i18n";
import type pt from "../pt-BR/shortcuts";

/** Configuración → Atajos: comandos, grabación, conflictos y pistas de los botones. */
export default {
  groupCall: "Llamada",
  groupCallHint: "Solo funcionan durante una llamada",
  groupGeneral: "General",
  groupGeneralHint: "Funcionan incluso mientras escribes",

  mute: "Silenciar / activar micrófono",
  camera: "Encender / apagar cámara",
  deafen: "Ensordecer",
  screen: "Compartir pantalla",
  search: "Buscar",
  settings: "Abrir configuración",
  servers: "Administrar servidores",
  friends: "Amigos",

  defaultIs: "Predeterminado: {keys}",
  noDefault: "Sin atajo predeterminado",
  restore: "Restaurar",
  restoreLabel: "Restaurar el atajo predeterminado de {command}",
  restoreAll: "Restaurar todos",
  variant: "Variante",
  addVariant: "Añadir una variante para {command}",
  removeShortcut: "Quitar {keys} de {command}",
  changeShortcut: "Cambiar el atajo {keys} de {command}",
  noShortcut: "Sin atajo",
  recordShortcut: "Grabar un atajo para {command}",
  pressKeys: "Pulsa las teclas…",
  recordHint: "Usa {ctrl}, {alt} o {shift} con otra tecla, o una tecla de {f1} a {f12}. {esc} cancela.",
  needsModifier: "{keys} sola estorba al escribir. Añade Ctrl, Alt o Shift, o usa una tecla de F1 a F12.",
  reserved: "{keys} ya lo usa el sistema y no puede ser un atajo.",
  conflict: "{keys} ya se usa en {command}. ¿Pasarlo a este comando?",
  cancel: "Cancelar",
  swap: "Cambiar",
  footer: "Los atajos funcionan con noxxie en primer plano, en cualquier pantalla, y los de llamada no se activan mientras escribes. Se guardan solo en este equipo.",
} satisfies Translation<typeof pt>;
