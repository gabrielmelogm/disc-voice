import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ariaShortcuts, checkShortcut, commandFor, conflictOf, getBindings, pauseShortcuts, registerShortcut, removeShortcut, resetAllShortcuts,
  resetShortcut, resetShortcutsForTests, setShortcut, shortcutText,
} from "./shortcuts";

const press = (init: KeyboardEventInit, target: EventTarget = window) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  localStorage.clear();
  resetShortcutsForTests();
});
afterEach(() => { document.body.innerHTML = ""; });

describe("shortcuts", () => {
  it("starts with the default shortcuts", () => {
    expect(getBindings()).toEqual({
      mute: ["Control+KeyD"], camera: ["Control+KeyE"], deafen: ["Control+KeyM"], screen: ["Control+Shift+KeyS"], search: ["Control+KeyK"],
      settings: ["Control+Semicolon"], servers: ["Control+Shift+KeyP"], friends: ["Control+Shift+KeyF"],
    });
    expect(shortcutText("Control+Semicolon")).toBe("Ctrl + ;");
    expect(shortcutText("Control+Shift+KeyS")).toBe("Ctrl + Shift + S");
    expect(ariaShortcuts(["Control+KeyD", "F8"])).toBe("Control+D F8");
  });

  it("rejects keys without a modifier and the ones the system uses", () => {
    expect(checkShortcut("KeyJ")).toBe("needsModifier");
    expect(checkShortcut("Space")).toBe("needsModifier");
    expect(checkShortcut("F8")).toBe("ok");
    expect(checkShortcut("Control+KeyC")).toBe("reserved");
    expect(checkShortcut("Control+KeyV")).toBe("reserved");
    expect(checkShortcut("Control+KeyW")).toBe("reserved");
    expect(checkShortcut("Alt+F4")).toBe("reserved");
    expect(checkShortcut("Control+Shift+KeyJ")).toBe("ok");
  });

  it("edits, adds and removes variants, and saves only what changed", () => {
    setShortcut("mute", 1, "F8");
    setShortcut("mute", 0, "Control+Shift+KeyM");
    expect(getBindings().mute).toEqual(["Control+Shift+KeyM", "F8"]);
    expect(JSON.parse(localStorage.getItem("noxxie.shortcuts")!)).toEqual({ mute: ["Control+Shift+KeyM", "F8"] });

    removeShortcut("mute", 1);
    expect(getBindings().mute).toEqual(["Control+Shift+KeyM"]);
    resetShortcut("mute");
    expect(getBindings().mute).toEqual(["Control+KeyD"]);
    expect(localStorage.getItem("noxxie.shortcuts")).toBeNull();
  });

  it("finds conflicts and moves the shortcut when swapping", () => {
    expect(conflictOf("Control+KeyK", "screen")).toBe("search");
    expect(conflictOf("Control+KeyK", "search")).toBeNull();
    setShortcut("screen", 0, "Control+KeyK");
    expect(getBindings().screen).toEqual(["Control+KeyK"]);
    expect(getBindings().search).toEqual([]);

    // Restoring takes the default back from whoever has it.
    resetShortcut("search");
    expect(getBindings().search).toEqual(["Control+KeyK"]);
    expect(getBindings().screen).toEqual([]);
    resetAllShortcuts();
    expect(getBindings().screen).toEqual(["Control+Shift+KeyS"]);
  });

  it("ignores invalid saved shortcuts and keeps the defaults of new commands", () => {
    localStorage.setItem("noxxie.shortcuts", JSON.stringify({ mute: ["F8", "KeyJ", "Control+KeyC", 3], unknown: ["F9"] }));
    resetShortcutsForTests();
    expect(getBindings().mute).toEqual(["F8"]);
    expect(getBindings().camera).toEqual(["Control+KeyE"]);
  });

  it("runs the command of a key press, but not while typing (except search)", () => {
    const mute = vi.fn();
    const search = vi.fn();
    const stop = [registerShortcut("mute", mute), registerShortcut("search", search)];

    const event = press({ key: "d", code: "KeyD", ctrlKey: true });
    expect(mute).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);

    const input = document.body.appendChild(document.createElement("input"));
    press({ key: "d", code: "KeyD", ctrlKey: true }, input);
    expect(mute).toHaveBeenCalledOnce();
    press({ key: "k", code: "KeyK", ctrlKey: true }, input);
    expect(search).toHaveBeenCalledOnce();
    // Going somewhere works while typing too.
    expect(commandFor(Object.assign(new KeyboardEvent("keydown", { key: "F", code: "KeyF", ctrlKey: true, shiftKey: true }), {}))).toBe("friends");

    // Held down, a key repeats: the command runs once.
    press({ key: "d", code: "KeyD", ctrlKey: true, repeat: true });
    expect(mute).toHaveBeenCalledOnce();

    const resume = pauseShortcuts();
    press({ key: "d", code: "KeyD", ctrlKey: true });
    expect(mute).toHaveBeenCalledOnce();
    resume();

    stop.forEach(remove => remove());
    press({ key: "d", code: "KeyD", ctrlKey: true });
    expect(mute).toHaveBeenCalledOnce();
  });

  it("follows the shortcuts the person chose", () => {
    setShortcut("mute", 1, "F8");
    expect(commandFor(new KeyboardEvent("keydown", { key: "F8", code: "F8" }))).toBe("mute");
    expect(commandFor(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))).toBe("search");
    expect(commandFor(new KeyboardEvent("keydown", { key: "d", code: "KeyD", ctrlKey: true, shiftKey: true }))).toBeNull();
  });
});
