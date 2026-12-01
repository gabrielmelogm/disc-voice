import type { Translation } from "@/i18n";
import type pt from "../pt-BR/errors";

export default {
  invalidInvite: "Paste a valid invite link or the full code.",
  connectionFailed: "Couldn't connect to the server. Check your connection and try again.",
  operationFailed: "Couldn't complete the action.",
  operationFailedRetry: "Couldn't complete the action. Please try again.",
  fileBlocked: "“{name}” can't be sent: this type of file can run programs on the computer of whoever opens it.",
  fileTooLarge: "“{name}” is over 15 MB, the limit per file.",
  fileEmpty: "“{name}” is empty.",
  uploadTooLarge: "The file is over the 15 MB limit.",
  uploadFailed: "Couldn't upload the file. Please try again.",
  uploadCanceled: "Upload canceled.",
  defaultImageName: "image",
} satisfies Translation<typeof pt>;
