import type { Translation } from "@/i18n";
import type pt from "../pt-BR/native";

export default {
  discordInVoice: "En un canal de voz",
  errorThemeTemplateInvalid: "La plantilla de tema no es válida.",
  errorDataExportInvalid: "No se pudieron preparar tus datos.",
  errorDownloadsFolderMissing: "No se encontró la carpeta Descargas.",
  errorWriteFailed: "No se pudo guardar el archivo.",
  errorFileInvalid: "Archivo no válido.",
  errorMediaOnly: "Solo se pueden descargar imágenes y videos.",
  errorLinkInvalid: "Enlace no válido.",
  errorLinkScheme: "Solo se pueden abrir enlaces http y https.",
  errorBrowserFailed: "No se pudo abrir el navegador.",
  errorPttShortcutInvalid: "Atajo no válido. Elige otra tecla.",
  errorPttKeyUnsupported: "Esta tecla no se puede usar como atajo. Elige otra.",
  errorPttRegisterFailed: "No se pudo registrar el atajo. Otra aplicación puede estar usando esa tecla.",
  errorPttPortalUnavailable: "El sistema no ofrece atajos globales. El atajo solo funciona con noxxie en primer plano.",
  errorPttNotConfirmed: "El atajo no se confirmó en el sistema. Solo funciona con noxxie en primer plano.",
  errorPttRefused: "El sistema rechazó el atajo. Prueba otra tecla.",
} satisfies Translation<typeof pt>;
