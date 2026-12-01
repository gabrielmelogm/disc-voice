import type { Translation } from "@/i18n";
import type pt from "../pt-BR/shortcuts";

/** Settings → Shortcuts: commands, recording, conflicts and button hints. */
export default {
  groupCall: "Call",
  groupCallHint: "Only work during a call",
  groupGeneral: "General",
  groupGeneralHint: "Work even while you type",

  mute: "Mute / unmute microphone",
  camera: "Turn camera on / off",
  deafen: "Deafen",
  screen: "Share screen",
  search: "Search",
  settings: "Open settings",
  servers: "Manage servers",
  friends: "Friends",

  defaultIs: "Default: {keys}",
  noDefault: "No default shortcut",
  restore: "Restore",
  restoreLabel: "Restore the default shortcut of {command}",
  restoreAll: "Restore all",
  variant: "Variant",
  addVariant: "Add a variant for {command}",
  removeShortcut: "Remove {keys} from {command}",
  changeShortcut: "Change the {keys} shortcut of {command}",
  noShortcut: "No shortcut",
  recordShortcut: "Record a shortcut for {command}",
  pressKeys: "Press the keys…",
  recordHint: "Use {ctrl}, {alt} or {shift} with another key, or a key from {f1} to {f12}. {esc} cancels.",
  needsModifier: "{keys} on its own gets in the way of typing. Add Ctrl, Alt or Shift, or use a key from F1 to F12.",
  reserved: "{keys} is already used by the system and can't be a shortcut.",
  conflict: "{keys} is already used by {command}. Move it to this command?",
  cancel: "Cancel",
  swap: "Move",
  footer: "Shortcuts work while noxxie is focused, on any screen, and the call ones don't fire while you type. They're saved on this computer only.",
} satisfies Translation<typeof pt>;
