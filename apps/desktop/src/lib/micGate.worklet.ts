/**
 * Runs the microphone gate (`micGate.ts`) on the audio thread: timers on the
 * page slow down while the window is hidden, the audio thread does not. It
 * posts the loudest peak about every 50 ms for the settings meter.
 */
import { Gate, type GateMessage, type GateSettings } from "./micGate";

// The AudioWorkletGlobalScope is not in the DOM typings.
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: { processorOptions?: unknown });
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}
declare function registerProcessor(name: string, processor: new (options?: { processorOptions?: unknown }) => AudioWorkletProcessor): void;
declare const sampleRate: number;

class MicGateProcessor extends AudioWorkletProcessor {
  private gate = new Gate(sampleRate);
  private settings: GateSettings;
  private held = false;
  private peak = 0;
  private counted = 0;
  private readonly every = Math.round(sampleRate * 0.05);

  constructor(options?: { processorOptions?: unknown }) {
    super(options);
    this.settings = (options?.processorOptions as { settings: GateSettings } | undefined)?.settings
      ?? { gain: 1, pushToTalk: false, threshold: -100 };
    this.port.onmessage = (event: MessageEvent<GateMessage>) => {
      if ("settings" in event.data) this.settings = event.data.settings;
      else this.held = event.data.held;
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const output = outputs[0]?.[0];
    if (!output) return true;
    const input = inputs[0]?.[0];
    if (input) output.set(input);
    else output.fill(0);
    this.peak = Math.max(this.peak, this.gate.process(output, this.settings, this.held));
    this.counted += output.length;
    if (this.counted >= this.every) {
      this.port.postMessage(this.peak);
      this.peak = 0;
      this.counted = 0;
    }
    return true;
  }
}

registerProcessor("disc-mic-gate", MicGateProcessor);
