import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { GateSettings } from "./micGate";
import type { AudioProcessing } from "./voice";

/** Which of a participant's videos. */
export type VideoSource = "screen" | "camera";

/**
 * A `voice.signal` payload, in the browser's JSON format. Descriptions from
 * the webview also name their video streams, since a browser cannot choose
 * stream IDs (the native engine uses `disc-call-screen`/`disc-call-camera`).
 */
export interface SignalData {
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  streams?: Record<string, VideoSource>;
}

export type CallEvent =
  | { type: "signal"; peerId: string; data: SignalData }
  | { type: "peerState"; peerId: string; state: RTCPeerConnectionState }
  | { type: "latency"; peerId: string; ms: number | null }
  | { type: "route"; peerId: string; route: { family: "ipv4" | "ipv6" | null; relay: boolean } | null }
  | { type: "speaking"; peerIds: string[] }
  | { type: "video"; peerId: string; source: VideoSource; active: boolean }
  | { type: "videoEnded"; source: VideoSource; message: string }
  /** The microphone's loudest moment (dBFS, after its volume), while the meter is on. */
  | { type: "inputLevel"; db: number }
  | { type: "error"; message: string };

export interface CallDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface CallConfig {
  iceServers: RTCIceServer[];
  /** PulseAudio names; empty for the system default. */
  inputId: string;
  outputId: string;
  muted: boolean;
  deafened: boolean;
  input: GateSettings;
  /** Echo cancellation, noise suppression and automatic gain on the microphone. */
  processing: AudioProcessing;
  /** From 0 to 1. */
  outputVolume: number;
}

/**
 * Calls run in Rust on Linux: WebKitGTK is built without WebRTC (there is no
 * RTCPeerConnection). The engine owns the peer connections, microphone,
 * speakers and screen encoding; the page relays its signaling and draws the
 * screens it receives (JPEG frames, like the native camera).
 */
export const nativeCall = {
  supported: async () => isTauri() && (await invoke<boolean>("call_native").catch(() => false)),
  /** Opens the microphone and speakers; resolves to the call's ID. */
  join(config: CallConfig, onEvent: (event: CallEvent) => void) {
    const channel = new Channel<CallEvent>();
    channel.onmessage = onEvent;
    return invoke<number>("call_join", { config, onEvent: channel });
  },
  /** Ends call `id`; a late leave never ends the call that replaced it. */
  leave: (id?: number) => invoke<void>("call_leave", { id: id ?? null }),
  /** Connects to exactly these peers. */
  peers: (selfId: string, peerIds: string[]) => invoke<void>("call_peers", { selfId, peerIds }),
  signal: (peerId: string, data: SignalData) => invoke<void>("call_signal", { peerId, data }),
  mute: (muted: boolean) => invoke<void>("call_mute", { muted }),
  deafen: (deafened: boolean) => invoke<void>("call_deafen", { deafened }),
  setInput: (inputId: string) => invoke<void>("call_set_input", { inputId }),
  setOutput: (outputId: string) => invoke<void>("call_set_output", { outputId }),
  devices: () => invoke<{ inputs: CallDevice[]; outputs: CallDevice[] }>("call_devices"),
  /** Sends what the screen engine captures (after its picker) to the call. */
  startScreen: (frameRate: number, bitrate: number) => invoke<void>("call_screen_start", { frameRate, bitrate }),
  /** Stops our screen and its audio. */
  stopScreen: () => invoke<void>("call_screen_stop"),
  /** Sends the computer's audio (minus this app's) with our screen. */
  startScreenAudio: () => invoke<void>("call_screen_audio_start"),
  stopScreenAudio: () => invoke<void>("call_screen_audio_stop"),
  /** Our local volume (0 to 1) for the audio of a peer's screen. */
  setScreenVolume: (peerId: string, volume: number) => invoke<void>("call_screen_volume", { peerId, volume }),
  /** Microphone volume, voice activity threshold and push-to-talk mode. */
  setInputSettings: (settings: GateSettings) => invoke<void>("call_input_settings", { settings }),
  /** Echo cancellation, noise suppression and automatic gain, from the next 10 ms. */
  setProcessing: (settings: AudioProcessing) => invoke<void>("call_processing", { settings }),
  /** The push-to-talk shortcut is held. */
  pushToTalk: (held: boolean) => invoke<void>("call_push_to_talk", { held }),
  /** Volume (0 to 1) of everything the call plays. */
  setOutputVolume: (volume: number) => invoke<void>("call_output_volume", { volume }),
  /** Our volume (0 to 2) for a peer's voice. */
  setVoiceVolume: (peerId: string, volume: number) => invoke<void>("call_voice_volume", { peerId, volume }),
  /** `inputLevel` events while on, for the settings meter. */
  meter: (on: boolean) => invoke<void>("call_meter", { on }),
  /** Sends what the camera engine captures (after `startForCall`) to the call. */
  startCamera: (frameRate: number, bitrate: number) => invoke<void>("call_camera_start", { frameRate, bitrate }),
  stopCamera: () => invoke<void>("call_camera_stop"),
  /** Next JPEG of a peer's screen or camera; empty when none arrived in time. */
  frame: (peerId: string, source: VideoSource) => invoke<ArrayBuffer>("call_video_frame", { peerId, source }),
};

/** Native devices in the shape the call settings list (MediaDeviceInfo). */
export function deviceInfos(devices: { inputs: CallDevice[]; outputs: CallDevice[] }): MediaDeviceInfo[] {
  const info = (kind: MediaDeviceKind) => (device: CallDevice) =>
    ({ deviceId: device.id, groupId: "", kind, label: device.name, toJSON: () => ({}) }) as MediaDeviceInfo;
  return [...devices.inputs.map(info("audioinput")), ...devices.outputs.map(info("audiooutput"))];
}
