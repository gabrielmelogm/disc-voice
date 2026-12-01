import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_INPUT, acceleratorFrom, acceleratorKey, acceleratorLabel, decibels, gateSettings, inputSettings, isAccelerator, sanitizeInput, saveInputSettings,
} from "./voiceInput";

const key = (code: string, modifiers: Partial<Record<"ctrlKey" | "shiftKey" | "altKey" | "metaKey", boolean>> = {}) =>
  ({ code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...modifiers });

beforeEach(() => localStorage.clear());

describe("input settings", () => {
  it("default to voice activity at -50 dB and full volumes", () => {
    expect(inputSettings()).toEqual(DEFAULT_INPUT);
  });

  it("persist across restarts", () => {
    saveInputSettings({ mode: "ptt", shortcut: "Control+KeyV", threshold: -30, inputVolume: 1.5, outputVolume: 0.4 });
    expect(inputSettings()).toEqual({ mode: "ptt", shortcut: "Control+KeyV", threshold: -30, inputVolume: 1.5, outputVolume: 0.4 });
  });

  it("keep stored or sent values in range", () => {
    expect(sanitizeInput({ mode: "loud" as never, shortcut: "rm -rf", threshold: -500, inputVolume: 9, outputVolume: Number.NaN }))
      .toEqual({ ...DEFAULT_INPUT, threshold: -100, inputVolume: 2 });
    localStorage.setItem("noxxie.voice.inputSettings", "not json");
    expect(inputSettings()).toEqual(DEFAULT_INPUT);
  });

  it("tell the gate whether to use push-to-talk", () => {
    expect(gateSettings({ ...DEFAULT_INPUT, mode: "ptt", inputVolume: 1.2 })).toEqual({ gain: 1.2, pushToTalk: true, threshold: -50 });
  });

  it("measure peaks in dBFS", () => {
    expect(decibels(1)).toBe(0);
    expect(decibels(0.1)).toBeCloseTo(-20);
    expect(decibels(0)).toBe(-100);
  });
});

describe("push-to-talk shortcut", () => {
  it("records a key with its modifiers, never a modifier alone", () => {
    expect(acceleratorFrom(key("KeyV", { ctrlKey: true, shiftKey: true }))).toBe("Control+Shift+KeyV");
    expect(acceleratorFrom(key("F8"))).toBe("F8");
    expect(acceleratorFrom(key("ControlLeft", { ctrlKey: true }))).toBeNull();
    expect(acceleratorFrom(key("MediaPlayPause"))).toBeNull();
  });

  it("accepts only what the system can bind", () => {
    expect(isAccelerator("Alt+Backquote")).toBe(true);
    expect(isAccelerator("Control+Control+KeyV")).toBe(false);
    expect(isAccelerator("Hyper+KeyV")).toBe(false);
    expect(isAccelerator("Control")).toBe(false);
  });

  it("releases on its key and reads well in the settings", () => {
    expect(acceleratorKey("Control+Shift+KeyV")).toBe("KeyV");
    expect(acceleratorLabel("Control+Shift+KeyV")).toBe("Ctrl + Shift + V");
    expect(acceleratorLabel("Backquote")).toBe("`");
    expect(acceleratorLabel("Numpad1")).toBe("Num 1");
  });
});
