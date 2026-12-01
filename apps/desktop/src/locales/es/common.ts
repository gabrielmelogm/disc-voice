import type { Translation } from "@/i18n";
import type pt from "../pt-BR/common";

export default {
  cancel: "Cancelar",
  save: "Guardar",
  saving: "Guardando…",
  close: "Cerrar",
  back: "Volver",
  confirm: "Confirmar",
  delete: "Eliminar",
  remove: "Quitar",
  edit: "Editar",
  copy: "Copiar",
  copied: "Copiado",
  send: "Enviar",
  done: "Listo",
  continue: "Continuar",
  retry: "Intentar de nuevo",
  loading: "Cargando…",
  soon: "Pronto",
  today: "Hoy",
  yesterday: "Ayer",
  todayAt: "Hoy a las {time}",
  yesterdayAt: "Ayer a las {time}",
  dateAt: "{date} a las {time}",
  unexpectedError: "Algo salió mal. Inténtalo de nuevo.",
} satisfies Translation<typeof pt>;
