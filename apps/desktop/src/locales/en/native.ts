import type { Translation } from "@/i18n";
import type pt from "../pt-BR/native";

export default {
  discordInVoice: "In a voice channel",
  errorThemeTemplateInvalid: "The theme template is invalid.",
  errorDownloadsFolderMissing: "Couldn't find the Downloads folder.",
  errorWriteFailed: "Couldn't save the file.",
  errorFileInvalid: "Invalid file.",
  errorMediaOnly: "Only images and videos can be downloaded.",
  errorLinkInvalid: "Invalid link.",
  errorLinkScheme: "Only http and https links can be opened.",
  errorBrowserFailed: "Couldn't open the browser.",
} satisfies Translation<typeof pt>;
