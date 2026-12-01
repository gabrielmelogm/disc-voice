import { devices } from "@/locales/devices";

/**
 * How the microphone is sent and the call is played: voice activity or
 * push-to-talk, the sensitivity threshold and the volumes. Saved on this
 * device and applied to the ongoing call right away.
 */

export type InputMode = "voice" | "ptt";

export interface InputSettings {
  mode: InputMode;
  /** Push-to-talk key, as an accelerator ("Control+Shift+KeyV", "F8"). */
  shortcut: string;
  /** Voice activity: below this peak, in dBFS, nothing is sent. */
  threshold: number;
  /** Microphone volume, from 0 to `MAX_INPUT_VOLUME`. */
  inputVolume: number;
  /** Volume of everything the call plays, from 0 to 1. */
  outputVolume: number;
}

/** The lowest threshold: the microphone always transmits. */
export const MIN_THRESHOLD = -100;
export const MAX_INPUT_VOLUME = 2;
export const DEFAULT_INPUT: InputSettings = { mode: "voice", shortcut: "F8", threshold: -50, inputVolume: 1, outputVolume: 1 };

const KEY = "noxxie.voice.inputSettings";

function number(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/** Keeps what came from storage (or the UI) in range. */
export function sanitizeInput(value: Partial<InputSettings>): InputSettings {
  return {
    mode: value.mode === "ptt" ? "ptt" : "voice",
    shortcut: typeof value.shortcut === "string" && isAccelerator(value.shortcut) ? value.shortcut : DEFAULT_INPUT.shortcut,
    threshold: number(value.threshold, MIN_THRESHOLD, 0, DEFAULT_INPUT.threshold),
    inputVolume: number(value.inputVolume, 0, MAX_INPUT_VOLUME, DEFAULT_INPUT.inputVolume),
    outputVolume: number(value.outputVolume, 0, 1, DEFAULT_INPUT.outputVolume),
  };
}

export function inputSettings(): InputSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}") as unknown;
    return sanitizeInput(saved && typeof saved === "object" ? saved as Partial<InputSettings> : {});
  } catch { return { ...DEFAULT_INPUT }; }
}

export function saveInputSettings(value: InputSettings) {
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* Not persisted. */ }
}

/** Peak (0 to 1) in dBFS; silence is `MIN_THRESHOLD`. */
export function decibels(peak: number) {
  return peak > 0 ? Math.max(MIN_THRESHOLD, 20 * Math.log10(peak)) : MIN_THRESHOLD;
}

/** What the gate receives: what the native engine and the worklet compare. */
export function gateSettings(settings: InputSettings) {
  return { gain: settings.inputVolume, pushToTalk: settings.mode === "ptt", threshold: settings.threshold };
}

const MODIFIERS: [keyof Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "metaKey">, string][] = [
  ["ctrlKey", "Control"], ["shiftKey", "Shift"], ["altKey", "Alt"], ["metaKey", "Super"],
];
const MODIFIER_NAMES = new Set(MODIFIERS.map(([, name]) => name));

/** Keys every backend can bind (the global-shortcut plugin and the XDG portal). */
const KEYS = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Numpad[0-9]|Numpad(Add|Subtract|Multiply|Divide|Decimal|Enter)|Space|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Tab|CapsLock|Insert|Delete|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|ScrollLock)$/;

export function isAccelerator(value: string) {
  const parts = value.split("+");
  const key = parts.pop() ?? "";
  return value.length <= 64 && KEYS.test(key) && parts.every(part => MODIFIER_NAMES.has(part)) && new Set(parts).size === parts.length;
}

/** The accelerator a key press makes; `null` for modifiers alone and unsupported keys. */
export function acceleratorFrom(event: Pick<KeyboardEvent, "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">): string | null {
  if (!KEYS.test(event.code)) return null;
  return [...MODIFIERS.filter(([flag]) => event[flag]).map(([, name]) => name), event.code].join("+");
}

/** The key (last part) of an accelerator: releasing it ends push-to-talk. */
export function acceleratorKey(accelerator: string) {
  return accelerator.split("+").at(-1) ?? "";
}

const KEY_LABELS: Record<string, string> = {
  Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", CapsLock: "Caps Lock", PageUp: "Page Up",
  PageDown: "Page Down", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", ScrollLock: "Scroll Lock",
  NumpadAdd: "Num +", NumpadSubtract: "Num -", NumpadMultiply: "Num *", NumpadDivide: "Num /", NumpadDecimal: "Num ,", NumpadEnter: "Num Enter",
  Control: "Ctrl", Super: "Super",
};

/** How one part of an accelerator reads: "Ctrl", "V", "Num 1", "↑". */
export function keyLabel(part: string) {
  if (part === "Space") return devices.t("keySpace");
  return KEY_LABELS[part] ?? part.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad(\d)$/, "Num $1");
}

/** "Ctrl + Shift + V", for the settings. */
export function acceleratorLabel(accelerator: string) {
  return accelerator.split("+").map(keyLabel).join(" + ");
}
