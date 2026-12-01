import type { Translation } from "@/i18n";
import type pt from "../pt-BR/common";

export default {
  cancel: "Cancel",
  save: "Save",
  saving: "Saving…",
  close: "Close",
  back: "Back",
  confirm: "Confirm",
  delete: "Delete",
  remove: "Remove",
  edit: "Edit",
  copy: "Copy",
  copied: "Copied",
  send: "Send",
  done: "Done",
  continue: "Continue",
  retry: "Try again",
  loading: "Loading…",
  soon: "Soon",
  today: "Today",
  yesterday: "Yesterday",
  todayAt: "Today at {time}",
  yesterdayAt: "Yesterday at {time}",
  dateAt: "{date} at {time}",
  unexpectedError: "Something went wrong. Please try again.",
} satisfies Translation<typeof pt>;
