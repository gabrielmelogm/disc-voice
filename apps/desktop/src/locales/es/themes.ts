import type { Translation } from "@/i18n";
import type pt from "../pt-BR/themes";

export default {
  templateName: "Mi tema",
  templateAuthor: "Tu nombre",
  fieldText: "El campo \"{field}\" debe ser un texto de {min} a {max} caracteres.",
  tooBig: "El tema puede tener hasta 200 KB.",
  invalidJson: "El archivo no es un JSON válido.",
  notAnObject: "El tema debe ser un objeto JSON.",
  unknownFields: "Campo desconocido en el tema: {fields}.",
  invalidBase: "El campo \"base\" debe ser \"light\" o \"dark\".",
  invalidColors: "El campo \"colors\" debe ser un objeto con los colores del tema.",
  unknownColor: "Color desconocido: \"{color}\". Usa los nombres de color de noxxie.",
  invalidColor: "El color \"{color}\" debe tener el formato #rrggbb o #rgb.",
  tooManyThemes: "Puedes guardar hasta {max} temas. Quita alguno para importar otro.",
  invalidLink: "Pega un enlace válido, que empiece con https://.",
  httpsOnly: "Usa un enlace https://.",
  downloadFailed: "No se pudo descargar el tema. Revisa que el enlace sea público.",
  linkError: "El enlace respondió con el error {status}.",
} satisfies Translation<typeof pt>;
