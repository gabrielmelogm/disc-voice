import workletUrl from "./micGate.worklet.ts?worker&url";
import type { GateMessage, GateSettings } from "./micGate";

/** The microphone as sent in webview calls: through its volume and gate. */
export interface MicChain {
  /** What the peers receive (the microphone itself where Web Audio cannot process it). */
  stream: MediaStream;
  /** The microphone itself (its tracks end when it is unplugged). */
  raw: MediaStream;
  settings: (settings: GateSettings) => void;
  /** Push-to-talk held. */
  hold: (held: boolean) => void;
  /** The peak (0 to 1, after the volume) about every 50 ms; `null` stops. */
  onLevel: (listener: ((peak: number) => void) | null) => void;
  /** Stops the microphone too. */
  stop: () => void;
}

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

/**
 * Routes `raw` through the gate worklet in `context`. Without AudioWorklet
 * the microphone goes out as is: its volume and gate then do not apply.
 */
export async function micChain(context: AudioContext | undefined, raw: MediaStream, initial: GateSettings): Promise<MicChain> {
  const stopRaw = () => raw.getTracks().forEach(track => { track.onended = null; track.stop(); });
  if (!context?.audioWorklet || typeof AudioWorkletNode === "undefined") {
    return { stream: raw, raw, settings: () => {}, hold: () => {}, onLevel: () => {}, stop: stopRaw };
  }
  let module = loaded.get(context);
  if (!module) {
    module = context.audioWorklet.addModule(workletUrl);
    loaded.set(context, module);
  }
  await module;
  const source = context.createMediaStreamSource(raw);
  const node = new AudioWorkletNode(context, "disc-mic-gate", {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit",
    processorOptions: { settings: initial },
  });
  const destination = context.createMediaStreamDestination();
  destination.channelCount = 1;
  source.connect(node).connect(destination);
  const post = (message: GateMessage) => node.port.postMessage(message);
  return {
    stream: destination.stream,
    raw,
    settings: settings => post({ settings }),
    hold: held => post({ held }),
    onLevel: listener => { node.port.onmessage = listener ? (event: MessageEvent<number>) => listener(event.data) : null; },
    stop: () => {
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      destination.stream.getTracks().forEach(track => track.stop());
      stopRaw();
    },
  };
}
