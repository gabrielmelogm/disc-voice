import type { Translation } from "@/i18n";
import type pt from "../pt-BR/errors";

export default {
  invalidInvite: "Pega un enlace de invitación válido o el código completo.",
  connectionFailed: "No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.",
  operationFailed: "No se pudo completar la operación.",
  operationFailedRetry: "No se pudo completar la operación. Inténtalo de nuevo.",
  fileBlocked: "No se puede enviar “{name}”: este tipo de archivo puede ejecutar programas en la computadora de quien lo abra.",
  fileTooLarge: "“{name}” pesa más de 15 MB, el límite por archivo.",
  fileEmpty: "“{name}” está vacío.",
  uploadTooLarge: "El archivo supera el límite de 15 MB.",
  uploadFailed: "No se pudo enviar el archivo. Inténtalo de nuevo.",
  uploadCanceled: "Envío cancelado.",
  defaultImageName: "imagen",
} satisfies Translation<typeof pt>;
