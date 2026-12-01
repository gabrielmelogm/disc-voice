import type { Translation } from "@/i18n";
import type pt from "../pt-BR/native";

export default {
  discordInVoice: "En un canal de voz",
  errorThemeTemplateInvalid: "La plantilla de tema no es válida.",
  errorDownloadsFolderMissing: "No se encontró la carpeta Descargas.",
  errorWriteFailed: "No se pudo guardar el archivo.",
  errorFileInvalid: "Archivo no válido.",
  errorMediaOnly: "Solo se pueden descargar imágenes y videos.",
  errorLinkInvalid: "Enlace no válido.",
  errorLinkScheme: "Solo se pueden abrir enlaces http y https.",
  errorBrowserFailed: "No se pudo abrir el navegador.",
} satisfies Translation<typeof pt>;
