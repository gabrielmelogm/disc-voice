import { describe, expect, it } from "vitest";
import { Gate } from "./micGate";

const RATE = 48_000;
const BLOCK = 960;
const block = (value: number) => new Float32Array(BLOCK).fill(value);
const voice = { gain: 1, pushToTalk: false, threshold: -40 };

describe("microphone gate (same rules as the native engine)", () => {
  it("silences blocks under the threshold and opens, with a fade, over it", () => {
    const gate = new Gate(RATE);
    const quiet = block(0.005);
    gate.process(quiet, voice, false);
    expect(quiet.every(sample => sample === 0)).toBe(true);
    const loud = block(0.2);
    expect(gate.process(loud, voice, false)).toBeCloseTo(0.2);
    expect(loud[0]).toBeLessThan(0.01);
    expect(loud[BLOCK - 1]).toBeCloseTo(0.2);
  });

  it("holds open 300 ms after speech, then fades out", () => {
    const gate = new Gate(RATE);
    gate.process(block(0.2), voice, false);
    for (let i = 0; i < 14; i++) {
      const soft = block(0.005);
      gate.process(soft, voice, false);
      expect(soft[BLOCK - 1]).toBeCloseTo(0.005);
    }
    const soft = block(0.005);
    gate.process(soft, voice, false);
    expect(soft[BLOCK - 1]).toBeCloseTo(0, 6);
    expect(soft[0]).toBeGreaterThan(0);
  });

  it("sends everything at the lowest threshold", () => {
    const gate = new Gate(RATE);
    const quiet = block(0.0001);
    gate.process(quiet, { ...voice, threshold: -100 }, false);
    expect(quiet[BLOCK - 1]).toBeCloseTo(0.0001, 6);
  });

  it("push-to-talk sends only while held, whatever the level", () => {
    const gate = new Gate(RATE);
    const ptt = { ...voice, pushToTalk: true };
    const released = block(0.5);
    gate.process(released, ptt, false);
    expect(released.every(sample => sample === 0)).toBe(true);
    const held = block(0.005);
    gate.process(held, ptt, true);
    expect(held[BLOCK - 1]).toBeCloseTo(0.005);
    const after = block(0.5);
    gate.process(after, ptt, false);
    expect(after[BLOCK - 1]).toBeCloseTo(0, 4);
  });

  it("applies the volume before the threshold and clips", () => {
    const gate = new Gate(RATE);
    const doubled = { ...voice, gain: 2 };
    const samples = block(0.006);
    expect(gate.process(samples, doubled, false)).toBeCloseTo(0.012);
    expect(samples[BLOCK - 1]).toBeCloseTo(0.012);
    expect(gate.process(block(0.9), doubled, false)).toBe(1);
  });
});
