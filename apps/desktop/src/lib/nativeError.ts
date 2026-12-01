import { common } from "@/locales/common";
import { native } from "@/locales/native";

/**
 * Codes the native commands (src-tauri) reject with, so the message follows
 * the app language. The details stay in the native log.
 */
const MESSAGES = {
  theme_template_invalid: "errorThemeTemplateInvalid",
  data_export_invalid: "errorDataExportInvalid",
  downloads_folder_missing: "errorDownloadsFolderMissing",
  write_failed: "errorWriteFailed",
  file_invalid: "errorFileInvalid",
  media_only: "errorMediaOnly",
  link_invalid: "errorLinkInvalid",
  link_scheme: "errorLinkScheme",
  browser_failed: "errorBrowserFailed",
  ptt_shortcut_invalid: "errorPttShortcutInvalid",
  ptt_key_unsupported: "errorPttKeyUnsupported",
  ptt_register_failed: "errorPttRegisterFailed",
  ptt_portal_unavailable: "errorPttPortalUnavailable",
  ptt_not_confirmed: "errorPttNotConfirmed",
  ptt_refused: "errorPttRefused",
} as const;

export function isNativeErrorCode(cause: unknown): cause is keyof typeof MESSAGES {
  return typeof cause === "string" && Object.hasOwn(MESSAGES, cause);
}

/** A native command's error in the current language; anything else gets a generic message. */
export function nativeErrorMessage(cause: unknown) {
  const key = typeof cause === "string" && Object.hasOwn(MESSAGES, cause) ? MESSAGES[cause as keyof typeof MESSAGES] : null;
  return key ? native.t(key) : common.t("unexpectedError");
}
