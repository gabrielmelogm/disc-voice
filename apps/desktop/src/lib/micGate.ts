/**
 * The microphone's volume and gate for calls in the webview, the same rules
 * as the native engine's (`packages/call-engine/src/input.rs`): the volume
 * first, then voice activity above a threshold (held open 300 ms after the
 * last loud block) or push-to-talk while the shortcut is held. Fades of 5 ms
 * in and 20 ms out avoid clicks.
 */

export interface GateSettings {
  gain: number;
  pushToTalk: boolean;
  /** dBFS; at -100 or below the gate never closes. */
  threshold: number;
}

const MIN_THRESHOLD = -100;
const HOLD_SECONDS = 0.3;
const ATTACK_SECONDS = 0.005;
const RELEASE_SECONDS = 0.02;

export class Gate {
  private hold = 0;
  private level = 0;
  constructor(private rate: number) {}

  /** Applies the volume and the gate to `samples` in place; returns the peak after the volume. */
  process(samples: Float32Array, settings: GateSettings, held: boolean): number {
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
      const value = Math.min(1, Math.max(-1, samples[i] * settings.gain));
      samples[i] = value;
      peak = Math.max(peak, Math.abs(value));
    }
    let open: boolean;
    if (settings.pushToTalk) {
      this.hold = 0;
      open = held;
    } else if (settings.threshold <= MIN_THRESHOLD || (peak > 0 && 20 * Math.log10(peak) >= settings.threshold)) {
      this.hold = Math.floor(this.rate * HOLD_SECONDS);
      open = true;
    } else {
      this.hold = Math.max(0, this.hold - samples.length);
      open = this.hold > 0;
    }
    const target = open ? 1 : 0;
    const step = 1 / (this.rate * (open ? ATTACK_SECONDS : RELEASE_SECONDS));
    for (let i = 0; i < samples.length; i++) {
      this.level = this.level < target ? Math.min(target, this.level + step) : Math.max(target, this.level - step);
      samples[i] *= this.level;
    }
    return peak;
  }
}

/** Messages the page sends the worklet. */
export type GateMessage = { settings: GateSettings } | { held: boolean };
