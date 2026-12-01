import type { Translation } from "@/i18n";
import type pt from "../pt-BR/ui";

export default {
  unread_one: "{count} unread message",
  unread_other: "{count} unread messages",
  unreadOver99: "More than 99 unread messages",
  live: "LIVE",
  minimize: "Minimize",
  maximize: "Maximize",
  restore: "Restore",
  panelWidth: "Width: {label}",
  resizeHint: "Drag to change the width",
  statusOnline: "Online",
  statusIdle: "Away",
  statusDnd: "Do not disturb",
  statusOffline: "Offline",
  hintOnline: "Switches to away on its own after a while without use",
  hintIdle: "Shows that you're not around",
  hintDnd: "Shows that you don't want to be interrupted",
  people_one: "{count} person",
  people_other: "{count} people",
} satisfies Translation<typeof pt>;
