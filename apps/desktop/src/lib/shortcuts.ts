import { useEffect, useRef, useSyncExternalStore } from "react";
import { acceleratorFrom, isAccelerator, keyLabel } from "@/lib/voiceInput";

/**
 * Keyboard shortcuts of the app: each command has one or more accelerators
 * ("Control+KeyD", "F8"), saved on this device. A single listener on the
 * window runs the command bound to a key press; the screens register what
 * each command does with `useShortcut`.
 */

export type CommandId = "mute" | "camera" | "deafen" | "screen" | "search" | "settings" | "servers" | "friends";
export type CommandGroup = "call" | "general";

export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Ctrl, or ⌘ on macOS. */
const mod = () => (isMac() ? "Super" : "Control");

export interface Command {
  id: CommandId;
  group: CommandGroup;
  defaults: () => string[];
  /** Works while typing in a text field. */
  whileTyping?: boolean;
}

export const COMMANDS: Command[] = [
  { id: "mute", group: "call", defaults: () => [`${mod()}+KeyD`] },
  { id: "camera", group: "call", defaults: () => [`${mod()}+KeyE`] },
  { id: "deafen", group: "call", defaults: () => [`${mod()}+KeyM`] },
  { id: "screen", group: "call", defaults: () => [`${mod()}+Shift+KeyS`] },
  // Going somewhere: the combinations type nothing, so they also work in a text field.
  { id: "search", group: "general", defaults: () => [`${mod()}+KeyK`], whileTyping: true },
  { id: "settings", group: "general", defaults: () => [`${mod()}+Semicolon`], whileTyping: true },
  { id: "servers", group: "general", defaults: () => [`${mod()}+Shift+KeyP`], whileTyping: true },
  { id: "friends", group: "general", defaults: () => [`${mod()}+Shift+KeyF`], whileTyping: true },
];

export type Bindings = Record<CommandId, string[]>;

/** A command holds its main shortcut plus a few variants. */
export const MAX_BINDINGS = 4;
const KEY = "noxxie.shortcuts";

const commandById = (id: string) => COMMANDS.find(command => command.id === id);

export function defaultBindings(): Bindings {
  return Object.fromEntries(COMMANDS.map(command => [command.id, command.defaults()])) as Bindings;
}

/** What came from storage, kept valid: unknown commands and keys are dropped. */
export function sanitizeBindings(value: unknown): Bindings {
  const result = defaultBindings();
  if (!value || typeof value !== "object") return result;
  for (const command of COMMANDS) {
    const list = (value as Record<string, unknown>)[command.id];
    if (!Array.isArray(list)) continue;
    const valid = list.filter((item): item is string => typeof item === "string" && isAccelerator(item) && checkShortcut(item) === "ok");
    result[command.id] = [...new Set(valid)].slice(0, MAX_BINDINGS);
  }
  return result;
}

function read(): Bindings {
  try { return sanitizeBindings(JSON.parse(localStorage.getItem(KEY) || "null")); }
  catch { return defaultBindings(); }
}

let bindings: Bindings = read();
const listeners = new Set<() => void>();

function save(next: Bindings) {
  bindings = next;
  // Only what differs from the defaults is kept, so new defaults reach everyone else.
  const defaults = defaultBindings();
  const changed = Object.fromEntries(COMMANDS.filter(c => next[c.id].join(" ") !== defaults[c.id].join(" ")).map(c => [c.id, next[c.id]]));
  try {
    if (Object.keys(changed).length) localStorage.setItem(KEY, JSON.stringify(changed));
    else localStorage.removeItem(KEY);
  } catch { /* Not persisted: lasts until the app closes. */ }
  for (const listener of listeners) listener();
}

export function getBindings(): Bindings {
  return bindings;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The shortcuts in use; the component updates when they change. */
export function useBindings(): Bindings {
  return useSyncExternalStore(subscribe, getBindings, getBindings);
}

export type ShortcutProblem = "ok" | "needsModifier" | "reserved";

const FUNCTION_KEY = /^F([1-9]|1[0-2])$/;

/** Shortcuts of the system, the webview and text editing, never taken over. */
function reserved(): Set<string> {
  const m = mod();
  return new Set([
    ...["KeyA", "KeyC", "KeyV", "KeyX", "KeyZ", "KeyY", "KeyW", "KeyQ", "KeyR"].map(key => `${m}+${key}`),
    `${m}+Shift+KeyZ`, `${m}+Shift+KeyI`, `${m}+Shift+KeyR`, `${m}+F5`, "Alt+F4", "F5", "Shift+Tab",
  ]);
}

/**
 * Whether an accelerator can be a shortcut: it needs a modifier (except the
 * function keys), so it doesn't get in the way of typing, and can't be one
 * the system or the text fields already use.
 */
export function checkShortcut(accelerator: string): ShortcutProblem {
  const parts = accelerator.split("+");
  const key = parts.at(-1) ?? "";
  if (parts.length === 1 && !FUNCTION_KEY.test(key)) return "needsModifier";
  if (reserved().has(accelerator)) return "reserved";
  return "ok";
}

/** The other command already using this accelerator, if any. */
export function conflictOf(accelerator: string, except: CommandId, current: Bindings = bindings): CommandId | null {
  return COMMANDS.find(command => command.id !== except && current[command.id].includes(accelerator))?.id ?? null;
}

/**
 * Puts `accelerator` in `slot` of a command (a new variant when `slot` is
 * past the end). Any other command using it loses it: confirm first with
 * `conflictOf`.
 */
export function setShortcut(id: CommandId, slot: number, accelerator: string) {
  const next = { ...bindings };
  for (const command of COMMANDS) {
    if (command.id !== id) next[command.id] = next[command.id].filter(item => item !== accelerator);
  }
  const list = [...next[id]];
  if (slot < list.length) list[slot] = accelerator;
  else list.push(accelerator);
  next[id] = [...new Set(list)].slice(0, MAX_BINDINGS);
  save(next);
}

export function removeShortcut(id: CommandId, slot: number) {
  save({ ...bindings, [id]: bindings[id].filter((_, index) => index !== slot) });
}

export function resetShortcut(id: CommandId) {
  const defaults = commandById(id)!.defaults();
  // Getting its default back takes it from whichever command had it.
  const next = { ...bindings, [id]: defaults };
  for (const command of COMMANDS) {
    if (command.id !== id) next[command.id] = next[command.id].filter(item => !defaults.includes(item));
  }
  save(next);
}

export function resetAllShortcuts() {
  save(defaultBindings());
}

export function isDefault(id: CommandId, current: Bindings = bindings) {
  return current[id].join(" ") === commandById(id)!.defaults().join(" ");
}

/** The keys of an accelerator, one per `kbd`: ["Ctrl", "Shift", "S"]; ⌘ and ⌥ on macOS. */
export function shortcutKeys(accelerator: string): string[] {
  const mac = isMac();
  return accelerator.split("+").map(part =>
    part === "Super" ? (mac ? "⌘" : "Super") : part === "Alt" && mac ? "⌥" : keyLabel(part));
}

export function shortcutText(accelerator: string) {
  return shortcutKeys(accelerator).join(" + ");
}

/** For `aria-keyshortcuts`: "Control+D F8" (key values, variants by spaces). */
export function ariaShortcuts(list: string[]) {
  return list.map(accelerator => accelerator.split("+").map(part =>
    part === "Super" ? "Meta" : part.replace(/^Key/, "").replace(/^Digit/, "")).join("+")).join(" ") || undefined;
}

/* ------------------------------------------------------------------------ */
/* Running the commands                                                      */
/* ------------------------------------------------------------------------ */

const handlers = new Map<CommandId, (() => void)[]>();
let paused = 0;

/** Stops the shortcuts while one is being recorded. */
export function pauseShortcuts() {
  paused++;
  let done = false;
  return () => { if (!done) { done = true; paused--; } };
}

/** The physical key, also from events that only say which character it typed. */
function codeOf(event: KeyboardEvent) {
  if (event.code) return event.code;
  const key = event.key ?? "";
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return key;
}

/** Typing in a text field: the shortcuts stay out of the way (except search). */
function typing(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !["checkbox", "radio", "range", "button", "submit", "reset", "color", "file"].includes(target.type);
}

/** The command a key press runs, if any. */
export function commandFor(event: KeyboardEvent, current: Bindings = bindings): CommandId | null {
  const accelerator = acceleratorFrom({ code: codeOf(event), ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey });
  if (!accelerator) return null;
  const command = COMMANDS.find(item => current[item.id].includes(accelerator));
  if (!command) return null;
  if (!command.whileTyping && typing(event.target)) return null;
  return command.id;
}

function onKeyDown(event: KeyboardEvent) {
  if (paused || event.defaultPrevented || event.repeat) return;
  const id = commandFor(event);
  const run = id && handlers.get(id)?.at(-1);
  if (!run) return;
  event.preventDefault();
  run();
}

/**
 * Registers what a command does; the latest registration wins until it is
 * removed. Returns the function that removes it.
 */
export function registerShortcut(id: CommandId, run: () => void) {
  if (!handlers.size && typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);
  const list = handlers.get(id) ?? [];
  list.push(run);
  handlers.set(id, list);
  return () => {
    const current = handlers.get(id) ?? [];
    const index = current.lastIndexOf(run);
    if (index >= 0) current.splice(index, 1);
    if (!current.length) handlers.delete(id);
    if (!handlers.size && typeof window !== "undefined") window.removeEventListener("keydown", onKeyDown);
  };
}

/** What a command does while the component is on screen (always its latest `run`). */
export function useShortcut(id: CommandId, run: () => void) {
  const latest = useRef(run);
  useEffect(() => { latest.current = run; });
  useEffect(() => registerShortcut(id, () => latest.current()), [id]);
}

/** Only in tests: back to the saved shortcuts, not paused. */
export function resetShortcutsForTests() {
  bindings = read();
  paused = 0;
}
