import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAnimations } from "@/lib/motion";
import { PulseIcon, swellOf } from "./PulseIcon";

function Toggle() {
  const [on, setOn] = useState(false);
  return <button type="button" onClick={() => setOn(!on)}><PulseIcon>{on ? <i>ligado</i> : <i>desligado</i>}</PulseIcon></button>;
}

/** Runs the animation frames by hand, `ms` apart. */
let frames: FrameRequestCallback[] = [];
let now = 0;
const advance = (ms: number) => act(() => { now += ms; const run = frames; frames = []; run.forEach(cb => cb(now)); });
const press = (button: HTMLElement) => { fireEvent.pointerDown(button, { button: 0 }); fireEvent.click(button, { detail: 1 }); };

describe("PulseIcon", () => {
  beforeEach(() => {
    frames = []; now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
  });
  afterEach(() => { setAnimations(true); vi.restoreAllMocks(); });

  it("shrinks the icon, swaps it at the flip and springs back", () => {
    render(<Toggle />);
    const button = screen.getByRole("button");
    press(button);
    // The state changed, but the old icon stays until the flip.
    expect(button).toHaveTextContent(/^desligado$/);
    advance(100);
    const icon = button.querySelector<HTMLElement>(".pulse-icon")!;
    expect(icon.style.transform).toMatch(/scale\(0\.\d+\)/);
    expect(button.style.transform).toMatch(/scale\(0\.9\d+\)/);
    advance(150);
    expect(button).toHaveTextContent(/^ligado$/);
    advance(400);
    expect(icon.style.transform).toBe("");
    expect(button.style.transform).toBe("");
  });

  it("changes at once from the keyboard, and with animations off", () => {
    render(<Toggle />);
    const button = screen.getByRole("button");
    fireEvent.click(button, { detail: 0 });
    expect(button).toHaveTextContent(/^ligado$/);
    expect(frames).toHaveLength(0);
    setAnimations(false);
    press(button);
    expect(button).toHaveTextContent(/^desligado$/);
    expect(frames).toHaveLength(0);
  });

  it("bounces past rest on the way back", () => {
    expect(swellOf(0)).toBe(0);
    expect(swellOf(0.4)).toBeCloseTo(1);
    expect(Math.min(...[0.8, 0.85, 0.9, 0.95].map(t => swellOf(t)))).toBeLessThan(0);
    expect(swellOf(1)).toBeCloseTo(0);
  });
});
