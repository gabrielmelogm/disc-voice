import type { Translation } from "@/i18n";
import type pt from "../pt-BR/native";

export default {
  discordInVoice: "In a voice channel",
  errorThemeTemplateInvalid: "The theme template is invalid.",
  errorDataExportInvalid: "Couldn't prepare your data.",
  errorDownloadsFolderMissing: "Couldn't find the Downloads folder.",
  errorWriteFailed: "Couldn't save the file.",
  errorFileInvalid: "Invalid file.",
  errorMediaOnly: "Only images and videos can be downloaded.",
  errorLinkInvalid: "Invalid link.",
  errorLinkScheme: "Only http and https links can be opened.",
  errorBrowserFailed: "Couldn't open the browser.",
  errorPttShortcutInvalid: "Invalid shortcut. Choose another key.",
  errorPttKeyUnsupported: "This key can't be used as a shortcut. Choose another one.",
  errorPttRegisterFailed: "Couldn't register the shortcut. Another app may be using that key.",
  errorPttPortalUnavailable: "The system doesn't offer global shortcuts. The shortcut only works while noxxie is focused.",
  errorPttNotConfirmed: "The shortcut wasn't confirmed in the system. It only works while noxxie is focused.",
  errorPttRefused: "The system refused the shortcut. Try another key.",
} satisfies Translation<typeof pt>;
