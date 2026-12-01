import type { Translation } from "@/i18n";
import type pt from "../pt-BR/themes";

export default {
  templateName: "My theme",
  templateAuthor: "Your name",
  fieldText: "The \"{field}\" field must be text with {min} to {max} characters.",
  tooBig: "The theme can be up to 200 KB.",
  invalidJson: "The file isn't valid JSON.",
  notAnObject: "The theme must be a JSON object.",
  unknownFields: "Unknown field in the theme: {fields}.",
  invalidBase: "The \"base\" field must be \"light\" or \"dark\".",
  invalidColors: "The \"colors\" field must be an object with the theme's colors.",
  unknownColor: "Unknown color: \"{color}\". Use noxxie's color names.",
  invalidColor: "The color \"{color}\" must be in #rrggbb or #rgb format.",
  tooManyThemes: "You can keep up to {max} themes. Remove one to import another.",
  invalidLink: "Paste a valid link, starting with https://.",
  httpsOnly: "Use an https:// link.",
  downloadFailed: "Couldn't download the theme. Check that the link is public.",
  linkError: "The link responded with error {status}.",
} satisfies Translation<typeof pt>;
