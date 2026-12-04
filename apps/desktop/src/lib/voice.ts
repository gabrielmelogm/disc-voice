import type { Channel, DrawMode, DrawPolicy, RealtimeEvent, ScreenInfo, ScreenRequest, SignalPayload, VoiceParticipant } from "@noxxie/shared";
import { voice } from "@/locales/voice";
import { DEFAULT_POLICY, ScreenAnnotations } from "./annotations";
import { api, message } from "./api";
import { nativeAudio } from "./audio";
import { cameraError, stopStream } from "./camera";
import { micChain, type MicChain } from "./micChain";
import { nativeCamera, type CameraClaim } from "./nativeCamera";
import { deviceInfos, nativeCall, type CallEvent, type VideoSource } from "./nativeCall";
import { nativeScreen, type ScreenClaim } from "./nativeScreen";
import { browserScreen } from "./browserScreen";
import { playLeaveSound, playMicSound, playScreenSound, playVoiceConnectSound } from "./notifications";
import { nativeErrorMessage } from "./nativeError";
import { nativePtt } from "./ptt";
import type { Realtime } from "./realtime";
import { opusStereo, screenAudio, type ScreenAudio } from "./screenAudio";
import { screenTrack, type ScreenTrack } from "./screenTrack";
import { acceleratorFrom, acceleratorKey, decibels, gateSettings, inputSettings, sanitizeInput, saveInputSettings, type InputSettings } from "./voiceInput";

export type ScreenQuality = "360p" | "720p" | "1080p";
export type ScreenFrameRate = 30 | 60;

/**
 * Screen sizes a call offers, with the upload for each frame rate. Every peer
 * gets its own copy (P2P mesh), so the upload is that times the others.
 */
export const SCREEN_QUALITIES: Record<ScreenQuality, { width: number; height: number; bitrate: Record<ScreenFrameRate, number>; label: string }> = {
  "360p": { width: 640, height: 360, bitrate: { 30: 800_000, 60: 1_200_000 }, get label() { return voice.t("screenQuality360"); } },
  "720p": { width: 1280, height: 720, bitrate: { 30: 1_500_000, 60: 2_500_000 }, get label() { return voice.t("screenQuality720"); } },
  "1080p": { width: 1920, height: 1080, bitrate: { 30: 2_500_000, 60: 4_000_000 }, get label() { return voice.t("screenQuality1080"); } },
};
export const SCREEN_FRAME_RATES: ScreenFrameRate[] = [30, 60];

/** What we choose when sharing the screen. */
export interface ScreenOptions {
  quality: ScreenQuality;
  frameRate: ScreenFrameRate;
  /** Send the computer's audio with it. */
  audio: boolean;
  /** Who may draw on it, from the start. */
  draw: DrawPolicy;
  /** Show the call's pointers and drawings over the shared monitor (the Linux and Windows apps). */
  overlay: boolean;
}

const DRAW_MODES: DrawMode[] = ["everyone", "chosen", "onlyMe"];

export function screenBitrate(quality: ScreenQuality, frameRate: ScreenFrameRate) {
  return SCREEN_QUALITIES[quality].bitrate[frameRate];
}

/** "1080p · 60 fps", for what we are sharing. */
export function screenLabel(share: { quality: ScreenQuality; frameRate: number }) {
  return `${share.quality} · ${share.frameRate} fps`;
}

/** The screen's audio: music and movies, in stereo. */
const SCREEN_AUDIO_BITRATE = 128_000;
const CAMERA_FRAME_RATE = 30;
/** How often to look for a webcam again while the button is dimmed (Linux has no devicechange for it). */
const CAMERA_WATCH_MS = 3_000;
/** How often the webview reads each peer connection's round trip. */
const LATENCY_EVERY_MS = 2_000;

export type CameraQuality = "360p" | "720p";

/**
 * Camera sizes a call offers. Every peer gets its own copy (P2P mesh), so
 * the upload is the bitrate times the others in the call.
 */
export const CAMERA_QUALITIES: Record<CameraQuality, { width: number; height: number; bitrate: number; label: string }> = {
  "360p": { width: 640, height: 360, bitrate: 600_000, get label() { return voice.t("cameraQuality360"); } },
  "720p": { width: 1280, height: 720, bitrate: 1_500_000, get label() { return voice.t("cameraQuality720"); } },
};

/**
 * A video to draw: a media stream (the webview's WebRTC) or JPEG frames
 * pulled from a native engine.
 */
export type VideoFeed = MediaStream | { pull: () => Promise<ArrayBuffer> };
/** A shared screen. */
export type ScreenFeed = VideoFeed;

export interface CameraOption {
  deviceId: string;
  label: string;
}

/** Our local volume for someone's shared screen audio. */
export interface ScreenVolume {
  /** From 0 to 1. */
  volume: number;
  muted: boolean;
}

export const DEFAULT_SCREEN_VOLUME: ScreenVolume = { volume: 1, muted: false };

/**
 * Our local volume for someone's voice: from 0 to `MAX_VOICE_VOLUME` (2 is
 * twice as loud), and `muted` silences them for us only. Apart from the
 * volume of their screen.
 */
export type VoiceVolume = ScreenVolume;
export const MAX_VOICE_VOLUME = 2;
export const DEFAULT_VOICE_VOLUME: VoiceVolume = { volume: 1, muted: false };

export type CameraPresence = "unknown" | "ready" | "none" | "missing";

export interface VoiceState {
  status: "idle" | "connecting" | "connected" | "reconnecting" | "error";
  channel: Channel | null;
  /** When we joined the current call (ms since the epoch), for its elapsed time. */
  since: number | null;
  participants: VoiceParticipant[];
  muted: boolean;
  deafened: boolean;
  error: string;
  devices: MediaDeviceInfo[];
  inputId: string;
  outputId: string;
  playbackBlocked: boolean;
  deviceBusy: boolean;
  /** Our own peer ID in the current call. */
  peerId: string;
  /** Whether this app can capture the screen natively. */
  screenSupported: boolean;
  /** Calls run in the native engine (Linux: WebKitGTK has no WebRTC). */
  native: boolean;
  /** `picking`: the system picker is open, waiting for the user. */
  screen: "idle" | "picking" | "live";
  screenInfo: ScreenInfo | null;
  /** What we send, for the local preview. */
  localScreen: ScreenFeed | null;
  /**
   * We watch our own screen in the call view. It starts off with each share:
   * drawing it costs as much memory as any other screen.
   */
  watchingOwnScreen: boolean;
  /** Screens received, by peer ID, in the order they arrived. */
  remoteScreens: Record<string, ScreenFeed>;
  /** The peer whose screen is expanded in the call view, if any. */
  focusedScreen: string | null;
  /** Peers whose screen we stopped receiving (they stop sending it to us). */
  pausedScreens: Record<string, true>;
  /** Peers that stopped receiving our screen. */
  screenPausedBy: Record<string, true>;
  /** Include the computer's audio when we share the screen (saved). */
  shareAudio: boolean;
  /** Quality and frame rate for the next share (saved). */
  screenQuality: ScreenQuality;
  screenFrameRate: ScreenFrameRate;
  /** Who may draw on the next screen we share (the mode is saved; the people, only for the session). */
  drawPolicy: DrawPolicy;
  /** Show the pointers and drawings over the monitor we share (saved). */
  screenOverlay: boolean;
  /** What our screen is being sent at, while we share it. */
  screenShare: { quality: ScreenQuality; frameRate: ScreenFrameRate } | null;
  /** The screen we share carries the computer's audio right now. */
  screenAudio: boolean;
  /** Our volume for each person's screen audio, by user ID (saved). */
  screenVolumes: Record<string, ScreenVolume>;
  /** Our volume for each person's voice, and whom we silenced for us, by user ID (saved). */
  voiceVolumes: Record<string, VoiceVolume>;
  /** The moderation silenced us in this server: the microphone stays off. */
  serverMuted: boolean;
  /** Something that happened to our call, like being moved; clears itself. */
  notice: string;
  /** Input mode, sensitivity and volumes (saved). */
  input: InputSettings;
  /** The push-to-talk shortcut is held. */
  talking: boolean;
  /** On Wayland, what the system says to press for push-to-talk. */
  pttTrigger: string | null;
  /** Why the push-to-talk shortcut could not be bound globally. */
  pttError: string;
  /** Whether this app can send a webcam in calls. */
  cameraSupported: boolean;
  camera: "idle" | "starting" | "live";
  /** Chosen webcam; empty for the default one. */
  cameraId: string;
  cameraQuality: CameraQuality;
  cameras: CameraOption[];
  /** Our webcam, for our own tile. */
  localCamera: VideoFeed | null;
  /** Webcams received, by peer ID. */
  remoteCameras: Record<string, VideoFeed>;
  /** Why the webcam failed; shown on the camera button, never with the call's `error`. */
  cameraError: string;
  /**
   * Whether there is a webcam to turn on: `none` (no webcam at all) and
   * `missing` (the chosen one is gone) dim the camera button.
   */
  cameraPresence: CameraPresence;
  /** Name of the chosen webcam (saved), to name it once it's unplugged. */
  cameraLabel: string;
}

/**
 * Round trips of the call, kept out of `VoiceState`: the server one changes on every
 * heartbeat (5 s) and a peer's every 2 s, and only the call's tiles show them, so they
 * must not re-render the whole app (`Voice.subscribeLatency`).
 */
/**
 * Who speaks in the call (peer ids), also kept out of `VoiceState`: it changes
 * up to every 150 ms, and only the speaking rings show it. Each ring listens on
 * its own (`useSpeaking`), so a change re-renders the rings that changed.
 */
export interface SpeakingSource {
  getSpeaking: () => string[];
  subscribeSpeaking: (listener: () => void) => () => void;
}

/** How the media reaches a peer: the selected ICE candidate pair. */
export interface ConnectionRoute {
  /** `null` when neither candidate carries an IP (an mDNS name). */
  family: "ipv4" | "ipv6" | null;
  /** Either side relays through TURN. */
  relay: boolean;
}

export interface CallLatency {
  /** To each peer in ms, once measured. */
  peers: Record<string, number>;
  /** To the server in ms; shown on our own tile. */
  server: number | null;
  /** To each peer, once ICE selects a pair. */
  routes: Record<string, ConnectionRoute>;
}

interface Peer {
  pc: RTCPeerConnection;
  /** Plays the peer's voice (through `boost` while it is above 100%). */
  audio: HTMLAudioElement;
  /** The peer's voice as received. */
  voice?: MediaStream;
  /** Amplifies the voice above 100%, which a media element can't do. */
  boost?: { source: MediaStreamAudioSourceNode; gain: GainNode; keepalive: HTMLAudioElement };
  /** The audio of the peer's shared screen, played apart from its voice. */
  screenAudio?: HTMLAudioElement;
  screenSender?: RTCRtpSender;
  screenAudioSender?: RTCRtpSender;
  /** The peer stopped receiving our screen: its senders carry nothing. */
  screenPaused?: boolean;
  /** The peer does not play our screen's audio (another screen is in focus there): it gets none. */
  screenAudioPaused?: boolean;
  cameraSender?: RTCRtpSender;
  /** What the peer's video streams are, as its signaling named them. */
  streams: Record<string, VideoSource>;
  makingOffer: boolean;
  ignoreOffer: boolean;
  settingAnswer: boolean;
  candidates: RTCIceCandidateInit[];
  queue: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
}

function preference(key: string) {
  try { return localStorage.getItem(`noxxie.voice.${key}`) || ""; } catch { return ""; }
}

function savePreference(key: string, value: string) {
  try { localStorage.setItem(`noxxie.voice.${key}`, value); } catch { /* Optional preference. */ }
}

/** Mute and deafen are preferences: they last across calls, instances and restarts. */
function savedFlag(key: string) {
  return preference(key) === "on";
}

function saveFlag(key: string, value: boolean) {
  savePreference(key, value ? "on" : "off");
}

function savedQuality(): CameraQuality {
  const saved = preference("cameraQuality");
  return saved in CAMERA_QUALITIES ? saved as CameraQuality : "360p";
}

function savedScreenQuality(): ScreenQuality {
  const saved = preference("screenQuality");
  return saved in SCREEN_QUALITIES ? saved as ScreenQuality : "1080p";
}

function savedScreenFrameRate(): ScreenFrameRate {
  return preference("screenFrameRate") === "60" ? 60 : 30;
}

function savedDrawPolicy(): DrawPolicy {
  const saved = preference("screenDrawMode") as DrawMode;
  return DRAW_MODES.includes(saved) ? { mode: saved, allowed: [] } : DEFAULT_POLICY;
}

/** Volumes saved under `key`, each from 0 to `max`. */
function savedVolumes(key: "screenVolumes" | "voiceVolumes", max: number): Record<string, ScreenVolume> {
  try {
    const saved = JSON.parse(preference(key) || "{}") as Record<string, Partial<ScreenVolume>>;
    const volumes: Record<string, ScreenVolume> = {};
    for (const [userId, value] of Object.entries(saved)) {
      if (!value || typeof value !== "object") continue;
      const volume = typeof value.volume === "number" && Number.isFinite(value.volume) ? Math.min(max, Math.max(0, value.volume)) : 1;
      volumes[userId] = { volume, muted: value.muted === true };
    }
    return volumes;
  } catch { return {}; }
}

const savedScreenVolumes = () => savedVolumes("screenVolumes", 1);
const savedVoiceVolumes = () => savedVolumes("voiceVolumes", MAX_VOICE_VOLUME);

/** What actually plays: 0 while muted. */
export function effectiveVolume(setting: ScreenVolume = DEFAULT_SCREEN_VOLUME) {
  return setting.muted ? 0 : setting.volume;
}

/**
 * The peer whose screen audio we hear: the screen in focus in the call view
 * (the same rule as `mainShare` there), so that with several screens shared
 * only the one being watched plays. The others, and every screen while ours
 * is in focus, stay silent; a person's voice is never affected. The audio of
 * our own share never plays, not even from another device of our account.
 */
export function audibleScreen(state: Pick<VoiceState, "participants" | "peerId" | "focusedScreen" | "pausedScreens" | "localScreen">): string | null {
  const self = state.participants.find(p => p.peerId === state.peerId)?.user.id;
  const remote = state.participants.filter(p => p.screen && p.peerId !== state.peerId && p.user.id !== self).map(p => p.peerId);
  const chosen = state.focusedScreen;
  if (chosen && remote.includes(chosen)) return chosen;
  if (chosen && chosen === state.peerId && state.localScreen) return null;
  return remote.find(peerId => !state.pausedScreens[peerId]) ?? null;
}

/**
 * Whether a peer's audio track is its screen's audio rather than its voice:
 * it travels in the screen's stream, which webview peers name in signaling
 * and native peers call `disc-call-screen`. Voice streams are never named.
 */
export function isScreenAudio(streamId: string, named: Record<string, VideoSource>) {
  return named[streamId] === "screen" || streamId === "disc-call-screen";
}

/**
 * What a peer's video stream is. Webview peers name theirs in signaling;
 * native peers use fixed IDs; older clients only sent screens.
 */
/**
 * Round trip of a peer connection in milliseconds: the selected ICE pair's
 * (STUN consent checks), else the RTCP-based one; `null` before either.
 */
export function roundTripMs(report: RTCStatsReport): number | null {
  const all = statsList(report);
  const pair = selectedPair(all);
  if (typeof pair?.currentRoundTripTime === "number") return Math.round(pair.currentRoundTripTime * 1000);
  const rtcp = all.filter(stats => stats.type === "remote-inbound-rtp" && typeof stats.roundTripTime === "number")
    .map(stats => stats.roundTripTime as number);
  return rtcp.length ? Math.round(Math.min(...rtcp) * 1000) : null;
}

function statsList(report: RTCStatsReport): Record<string, unknown>[] {
  const all: Record<string, unknown>[] = [];
  report.forEach(stats => all.push(stats as Record<string, unknown>));
  return all;
}

/** The transport's selected ICE pair, else a nominated one that succeeded. */
function selectedPair(all: Record<string, unknown>[]) {
  const selected = all.find(stats => stats.type === "transport" && stats.selectedCandidatePairId)?.selectedCandidatePairId;
  return all.find(stats => stats.type === "candidate-pair"
    && (selected ? stats.id === selected : stats.nominated && stats.state === "succeeded"));
}

function ipFamily(candidate?: Record<string, unknown>): ConnectionRoute["family"] {
  const address = candidate?.address ?? candidate?.ip;
  if (typeof address !== "string") return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return "ipv4";
  return address.includes(":") ? "ipv6" : null;
}

/** The route of a peer connection's selected ICE pair; `null` before ICE selects one. */
export function connectionRoute(report: RTCStatsReport): ConnectionRoute | null {
  const all = statsList(report);
  const pair = selectedPair(all);
  if (!pair) return null;
  const local = all.find(stats => stats.id === pair.localCandidateId);
  const remote = all.find(stats => stats.id === pair.remoteCandidateId);
  return {
    family: ipFamily(local) ?? ipFamily(remote),
    relay: local?.candidateType === "relay" || remote?.candidateType === "relay",
  };
}

export function videoSource(streamId: string, named: Record<string, VideoSource>): VideoSource {
  return named[streamId] ?? (streamId.includes("camera") ? "camera" : "screen");
}

export interface AudioProcessing {
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
}

const PROCESSING_DEFAULTS: AudioProcessing = { noiseSuppression: true, echoCancellation: true, autoGainControl: true };

/**
 * Capture processing switches from the settings screen. The native engine
 * (Linux) runs WebRTC's processing itself; WebView2 gets them as
 * `getUserMedia` constraints. Both apply them during a call (`Voice.setProcessing`).
 */
export function audioProcessing(): AudioProcessing {
  try {
    const saved = JSON.parse(localStorage.getItem("noxxie.voice.processing") || "{}") as Partial<AudioProcessing>;
    return {
      noiseSuppression: saved.noiseSuppression ?? PROCESSING_DEFAULTS.noiseSuppression,
      echoCancellation: saved.echoCancellation ?? PROCESSING_DEFAULTS.echoCancellation,
      autoGainControl: saved.autoGainControl ?? PROCESSING_DEFAULTS.autoGainControl,
    };
  } catch { return { ...PROCESSING_DEFAULTS }; }
}

export function saveAudioProcessing(value: AudioProcessing) {
  try { localStorage.setItem("noxxie.voice.processing", JSON.stringify(value)); } catch { /* Not persisted. */ }
}

export function voiceError(error: unknown): string {
  // Native commands reject with the engine's message.
  if (typeof error === "string") return error;
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError") return voice.t("micDenied");
    if (error.name === "NotFoundError") return voice.t("micNotFound");
    if (error.name === "NotReadableError") return voice.t("micUnreadable");
    if (error.name === "OverconstrainedError") return voice.t("micUnavailable");
  }
  return message(error);
}

export class Voice {
  private state: VoiceState = {
    status: "idle", channel: null, since: null, participants: [], muted: savedFlag("muted"), deafened: savedFlag("deafened"), error: "",
    devices: [], inputId: preference("input"), outputId: preference("output"), playbackBlocked: false, deviceBusy: false,
    peerId: "", screenSupported: false, native: false, screen: "idle", screenInfo: null, localScreen: null, watchingOwnScreen: false, remoteScreens: {}, focusedScreen: null, pausedScreens: {}, screenPausedBy: {},
    shareAudio: preference("screenAudio") !== "off", screenAudio: false, screenVolumes: savedScreenVolumes(),
    voiceVolumes: savedVoiceVolumes(), serverMuted: false, notice: "", input: inputSettings(), talking: false, pttTrigger: null, pttError: "",
    screenQuality: savedScreenQuality(), screenFrameRate: savedScreenFrameRate(), screenShare: null,
    drawPolicy: savedDrawPolicy(), screenOverlay: preference("screenOverlay") !== "off",
    cameraSupported: typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia,
    camera: "idle", cameraId: preference("camera"), cameraQuality: savedQuality(), cameras: [], localCamera: null, remoteCameras: {},
    cameraError: "", cameraPresence: "unknown", cameraLabel: preference("cameraLabel"),
  };
  private changes = new Set<() => void>();
  private latency: CallLatency = { peers: {}, server: null, routes: {} };
  private latencyChanges = new Set<() => void>();
  private speaking: string[] = [];
  private speakingChanges = new Set<() => void>();
  /** What we send: the microphone through its volume and gate (`mic`). */
  private stream?: MediaStream;
  private mic?: MicChain;
  /** Processing switched during a device change: reopen the microphone after it. */
  private processingPending = false;
  /** Who listens to the microphone level (the settings meter), in dBFS. */
  private levelListeners = new Set<(db: number) => void>();
  /** The shortcut bound for push-to-talk (empty: none). */
  private pttShortcut = "";
  /** Increments on every bind, so a late answer or press is ignored. */
  private pttAttempt = 0;
  /** Held through the global shortcut, and through the window's own keys. */
  private pttHeld = { global: false, window: false };
  private peers = new Map<string, Peer>();
  private generation = 0;
  private peerId = "";
  private joined = false;
  /** The user asked to join (not an automatic reconnect): the connect cue plays once confirmed. */
  private announceJoin = false;
  private iceServers: RTCIceServer[] = [];
  private deadline?: ReturnType<typeof setTimeout>;
  private meter?: ReturnType<typeof setInterval>;
  private context?: AudioContext;
  private analysers = new Map<string, { source: MediaStreamAudioSourceNode; analyser: AnalyserNode; samples: Float32Array<ArrayBuffer> }>();
  private offEvent?: () => void;
  private offStatus?: () => void;
  private wasConnected = false;
  private share?: ScreenTrack;
  /** Upload cap of our screen for each peer, from the chosen quality. */
  private shareBitrate = screenBitrate("1080p", 30);
  /** The computer's audio, sent with `share` in the webview's connections. */
  private shareAudio?: ScreenAudio;
  /** Peers we asked to stop sending us their screen's audio, since it would not play. */
  private screenAudioOff = new Set<string>();
  private screenClaim?: ScreenClaim;
  /** Increments on every screen start/stop, so a late picker answer is ignored. */
  private screenAttempt = 0;
  private nativeSupport?: Promise<boolean>;
  /** The native engine's call, while one runs (it then owns all media). */
  private nativeId?: number;
  /** Connection state of each peer of the native call. */
  private nativeStates = new Map<string, RTCPeerConnectionState>();
  private nativeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The native engine is sending our screen. */
  private nativeShare = false;
  /** Our webcam in the webview's peer connections. */
  private cameraShare?: { stream: MediaStream; track: MediaStreamTrack };
  private cameraClaim?: CameraClaim;
  /** Increments on every camera start/stop, so a late answer is ignored. */
  private cameraAttempt = 0;
  /** The native engine is sending our webcam. */
  private nativeCamera = false;
  /** Looks for a webcam again while none is there to turn on. */
  private cameraWatch?: ReturnType<typeof setInterval>;
  private latencyTimer?: ReturnType<typeof setInterval>;
  private offLatency?: () => void;

  /** Pointers and drawings on the call's shared screens, kept apart so they don't re-render the call. */
  readonly annotations: ScreenAnnotations;

  constructor(private realtime: Realtime) {
    this.annotations = new ScreenAnnotations(
      realtime,
      () => ({ channelId: this.state.channel?.id ?? null, peerId: this.state.peerId, participants: this.state.participants }),
      () => this.state.participants.find(p => p.peerId === this.state.peerId)?.user.id,
    );
  }

  private isNative() {
    this.nativeSupport ??= nativeCall.supported().catch(() => false);
    return this.nativeSupport;
  }

  /** The microphone is open: ours (browser) or the engine's. */
  private get mediaReady() {
    return !!this.stream || this.nativeId !== undefined;
  }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.changes.add(listener);
    return () => { this.changes.delete(listener); };
  };
  getLatency = () => this.latency;
  subscribeLatency = (listener: () => void) => {
    this.latencyChanges.add(listener);
    return () => { this.latencyChanges.delete(listener); };
  };
  getSpeaking = () => this.speaking;
  subscribeSpeaking = (listener: () => void) => {
    this.speakingChanges.add(listener);
    return () => { this.speakingChanges.delete(listener); };
  };
  private setSpeaking(next: string[]) {
    if (next.join() === this.speaking.join()) return;
    this.speaking = next;
    this.speakingChanges.forEach(listener => listener());
  }
  private setLatency(next: Partial<CallLatency>) {
    this.latency = { ...this.latency, ...next };
    this.latencyChanges.forEach(listener => listener());
  }
  private update(next: Partial<VoiceState>) {
    const heard = audibleScreen(this.state);
    this.state = { ...this.state, ...next };
    // The focus moved to another screen (or it ended): its audio follows at once.
    const now = audibleScreen(this.state);
    if (now !== heard) for (const peerId of [heard, now]) if (peerId) this.applyScreenVolume(peerId);
    this.syncScreenAudio();
    this.changes.forEach(listener => listener());
  }

  start() {
    this.offEvent = this.realtime.onEvent(event => { this.event(event); this.annotations.handle(event); });
    this.offStatus = this.realtime.subscribe(() => {
      const connected = this.realtime.getSnapshot().status === "connected";
      if (!connected && this.wasConnected && this.state.channel && this.state.status !== "error") {
        this.cleanup();
        this.update({ status: "reconnecting", participants: [] });
        this.setSpeaking([]);
      }
      this.wasConnected = connected;
    });
    this.wasConnected = this.realtime.getSnapshot().status === "connected";
    this.setLatency({ server: this.realtime.latency });
    this.offLatency = this.realtime.onLatency(server => this.setLatency({ server }));
    navigator.mediaDevices?.addEventListener("devicechange", this.deviceChange);
    window.addEventListener("pagehide", this.leave);
    window.addEventListener("keydown", this.pttKeyDown);
    window.addEventListener("keyup", this.pttKeyUp);
    window.addEventListener("blur", this.pttBlur);
    void this.refreshDevices();
    if (browserScreen.supported()) this.update({ screenSupported: true });
    else void nativeScreen.supported().then(screenSupported => this.update({ screenSupported }), () => {});
    void this.isNative().then(native => {
      if (!native) return;
      this.update({ native });
      void this.refreshDevices();
    });
    // Linux sends the native camera; the webview's getUserMedia corrupts it.
    void nativeCamera.supported().then(cameraSupported => { if (cameraSupported) this.update({ cameraSupported }); }, () => {});
  }

  dispose() {
    this.offEvent?.();
    this.annotations.reset();
    this.offStatus?.();
    this.offLatency?.();
    navigator.mediaDevices?.removeEventListener("devicechange", this.deviceChange);
    window.removeEventListener("pagehide", this.leave);
    window.removeEventListener("keydown", this.pttKeyDown);
    window.removeEventListener("keyup", this.pttKeyUp);
    window.removeEventListener("blur", this.pttBlur);
    this.leave();
  }

  /** A device was plugged or unplugged: microphones, outputs and, in a call, webcams. */
  private deviceChange = () => {
    void this.refreshDevices();
    if (this.joined) void this.listCameras().catch(() => {});
  };

  refreshDevices = async () => {
    try {
      if (this.state.native) {
        this.update({ devices: deviceInfos(await nativeCall.devices()) });
        return;
      }
      const devices = await navigator.mediaDevices?.enumerateDevices();
      this.update({ devices: devices || [] });
    } catch { /* Permission/device errors are reported when capture starts. */ }
  };

  private send(command: Parameters<Realtime["send"]>[0]) {
    this.realtime.send(command);
  }

  private capture(inputId: string) {
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
      throw new Error(voice.t("webrtcUnavailable"));
    }
    return navigator.mediaDevices.getUserMedia({
      audio: { deviceId: inputId ? { exact: inputId } : undefined, ...audioProcessing() },
      video: false,
    });
  }

  join = async (channel: Channel) => {
    if (channel.type !== "voice") return;
    const announce = this.state.status !== "reconnecting";
    this.leave();
    this.announceJoin = announce;
    const generation = this.generation;
    this.update({ channel, since: Date.now(), status: "connecting", error: "" });
    try {
      if (this.realtime.getSnapshot().status !== "connected") throw new Error(voice.t("waitRealtime"));
      const native = await this.isNative();
      if (generation !== this.generation) return;
      if (!native) {
        this.context = new AudioContext();
        void this.context.resume().catch(() => {});
      }
      this.deadline = setTimeout(() => this.fail(voice.t("voiceTimeout")), 30_000);
      if (nativeAudio.available()) await nativeAudio.action({ type: "stopAll" });
      if (generation !== this.generation) return;
      const config = await api.voiceConfig();
      if (generation !== this.generation) return;
      if (native) {
        const id = await nativeCall.join({
          iceServers: config.iceServers, inputId: this.state.inputId, outputId: this.state.outputId,
          muted: this.state.muted || this.state.deafened, deafened: this.state.deafened,
          input: gateSettings(this.state.input), processing: audioProcessing(), outputVolume: this.state.input.outputVolume,
        }, event => { if (generation === this.generation) this.nativeEvent(event); });
        if (generation !== this.generation) { void nativeCall.leave(id).catch(() => {}); return; }
        this.nativeId = id;
        if (this.levelListeners.size) void nativeCall.meter(true).catch(() => {});
      } else {
        const mic = await this.openMic(this.state.inputId, generation);
        if (!mic) return;
        this.useMic(mic);
      }
      this.syncPtt();
      this.iceServers = config.iceServers;
      void this.refreshDevices();
      this.send({ type: "voice.join", channelId: channel.id, muted: this.state.muted || this.state.deafened, deafened: this.state.deafened });
    } catch (error) {
      if (generation === this.generation) this.fail(voiceError(error));
    }
  };

  leave = () => {
    if (this.state.channel && this.realtime.getSnapshot().status === "connected") {
      try { this.send({ type: "voice.leave" }); } catch { /* Socket closed concurrently. */ }
    }
    this.cleanup();
    this.update({ status: "idle", channel: null, since: null, participants: [], error: "", playbackBlocked: false, deviceBusy: false, peerId: "", serverMuted: false });
    this.setSpeaking([]);
  };

  private noticeTimer?: ReturnType<typeof setTimeout>;
  /** Tells the user what happened to their call, for a few seconds. */
  private notify(notice: string) {
    clearTimeout(this.noticeTimer);
    this.update({ notice });
    this.noticeTimer = setTimeout(() => this.update({ notice: "" }), 8_000);
  }

  /** Whether our microphone may send: our switches, and the moderation's silence. */
  private micOn() {
    return !this.state.muted && !this.state.deafened && !this.state.serverMuted;
  }

  /** The user hangs up: the cue plays here, not on the leaves the app does on its own. */
  hangUp = () => {
    if (this.state.channel && this.state.status !== "error") playLeaveSound();
    this.leave();
  };

  private fail(error: string) {
    const channel = this.state.channel;
    this.leave();
    this.update({ status: "error", channel, error });
  }

  /** Opens the microphone and its gate; `undefined` when the call was left meanwhile. */
  private async openMic(inputId: string, generation: number) {
    const raw = await this.capture(inputId);
    if (generation !== this.generation) { raw.getTracks().forEach(track => track.stop()); return; }
    const gate = gateSettings(this.state.input);
    // Without the worklet the microphone still works, at its own level.
    const mic = await micChain(this.context, raw, gate).catch(() => micChain(undefined, raw, gate));
    if (generation !== this.generation) { mic.stop(); return; }
    return mic;
  }

  /** Sends `mic` from now on (the caller replaces the peers' tracks). */
  private useMic(mic: MicChain) {
    this.mic = mic;
    this.stream = mic.stream;
    mic.stream.getAudioTracks().forEach(track => { track.enabled = this.micOn(); });
    mic.raw.getAudioTracks().forEach(track => {
      track.onended = () => {
        if (this.mic === mic) this.fail(voice.t("micDisconnected"));
      };
    });
    mic.hold(this.state.talking);
    if (this.levelListeners.size) mic.onLevel(peak => this.emitLevel(decibels(peak)));
  }

  toggleMute = () => {
    // Only someone with "Silenciar membros" lifts the moderation's silence.
    if (this.state.serverMuted && this.state.channel) {
      this.notify(voice.t("mutedCantUnmute"));
      return;
    }
    this.update({ muted: !this.state.muted });
    saveFlag("muted", this.state.muted);
    this.syncControls();
    // Feedback only in a call; before joining, the button just sets how we will enter.
    if (this.state.channel) playMicSound();
  };
  toggleDeafen = () => {
    this.update({ deafened: !this.state.deafened });
    saveFlag("deafened", this.state.deafened);
    this.syncControls();
  };
  /** Turns the microphone on or off as our switches and the moderation say. */
  private applyMic() {
    this.stream?.getAudioTracks().forEach(track => { track.enabled = this.micOn(); });
    if (this.nativeId !== undefined) void nativeCall.mute(!this.micOn()).catch(() => {});
  }
  private syncControls() {
    this.applyMic();
    this.peers.forEach((_, id) => {
      this.applyVoiceVolume(id);
      this.applyScreenVolume(id);
    });
    if (this.nativeId !== undefined) void nativeCall.deafen(this.state.deafened).catch(() => {});
    if (this.joined) {
      try {
        this.send({
          type: "voice.state", muted: this.state.muted || this.state.deafened, deafened: this.state.deafened,
          screen: this.state.screen === "live", camera: this.state.camera === "live",
          screenAudio: this.state.screen === "live" && this.state.screenAudio,
        });
        if (this.state.screen === "live") this.annotations.restorePolicy();
      } catch { /* Reconnect restores controls. */ }
    }
  }

  /**
   * Opens the system picker and sends what the user chose to everyone in
   * the call, as a video track on the existing peer connections (adding it
   * renegotiates them). Peers that join later get it too. The choices are
   * saved for the next time; without them, the saved ones are used.
   */
  startScreen = async (options?: Partial<ScreenOptions>) => {
    if (!this.joined || this.state.screen !== "idle") return;
    const quality = options?.quality && options.quality in SCREEN_QUALITIES ? options.quality : this.state.screenQuality;
    const frameRate: ScreenFrameRate = options?.frameRate === 60 || options?.frameRate === 30 ? options.frameRate : this.state.screenFrameRate;
    const audio = options?.audio ?? this.state.shareAudio;
    const draw = options?.draw && DRAW_MODES.includes(options.draw.mode) ? options.draw : this.state.drawPolicy;
    const overlay = options?.overlay ?? this.state.screenOverlay;
    savePreference("screenQuality", quality);
    savePreference("screenFrameRate", String(frameRate));
    savePreference("screenAudio", audio ? "on" : "off");
    savePreference("screenDrawMode", draw.mode);
    saveFlag("screenOverlay", overlay);
    this.update({ screenQuality: quality, screenFrameRate: frameRate, shareAudio: audio, drawPolicy: draw, screenOverlay: overlay });
    const size = SCREEN_QUALITIES[quality];
    const request: ScreenRequest = { maxWidth: size.width, maxHeight: size.height, frameRate, cursor: true };
    const bitrate = screenBitrate(quality, frameRate);
    if (browserScreen.supported()) {
      await this.startBrowserScreen(request, { quality, frameRate, audio, draw, bitrate });
      return;
    }
    const generation = this.generation;
    const attempt = ++this.screenAttempt;
    const claim: ScreenClaim = nativeScreen.claim(() => {
      if (this.screenClaim !== claim) return;
      this.screenClaim = undefined;
      if (this.state.screen === "live") playScreenSound();
      this.endScreen();
      this.update({ error: voice.t("screenTakenByTest") });
      this.syncControls();
    });
    this.screenClaim = claim;
    this.update({ screen: "picking", error: "" });
    const current = () => generation === this.generation && attempt === this.screenAttempt && this.screenClaim === claim;
    try {
      const info = await nativeScreen.start(request);
      if (!current()) return;
      if (!info) {
        this.screenClaim = undefined;
        this.update({ screen: "idle" });
        return;
      }
      if (this.nativeId !== undefined) {
        // The engine encodes the capture's raw frames; our preview is
        // drawn from its JPEG ones, like the settings test.
        this.nativeShare = true;
        await nativeCall.startScreen(info.frameRate, bitrate);
        if (!current()) { void nativeCall.stopScreen().catch(() => {}); return; }
        this.annotations.startSharing(draw);
        this.update({ screen: "live", screenInfo: info, localScreen: { pull: nativeScreen.frame }, watchingOwnScreen: false, screenShare: { quality, frameRate } });
        this.syncControls();
        playScreenSound();
        if (audio) void this.startNativeScreenAudio(current);
        return;
      }
      const share: ScreenTrack = screenTrack(nativeScreen.frame, info.frameRate, error => {
        if (this.share !== share) return;
        this.stopScreen();
        this.update({ error });
      });
      this.share = share;
      this.shareBitrate = bitrate;
      this.peers.forEach(peer => this.sendScreen(peer));
      this.annotations.startSharing(draw);
      this.update({ screen: "live", screenInfo: info, localScreen: share.stream, watchingOwnScreen: false, screenShare: { quality, frameRate } });
      this.syncControls();
      playScreenSound();
      if (audio) void this.startScreenAudio(share);
    } catch (error) {
      if (!current()) return;
      this.nativeShare = false;
      this.screenClaim = undefined;
      claim.release();
      this.update({ screen: "idle", error: voiceError(error) });
    }
  };

  /**
   * The web client: the browser's picker chooses what to share, and its
   * stream (with the tab's or computer's audio, if shared) goes straight
   * into the peer connections.
   */
  private async startBrowserScreen(request: ScreenRequest, options: {
    quality: ScreenQuality; frameRate: ScreenFrameRate; audio: boolean; draw: DrawPolicy; bitrate: number;
  }) {
    const generation = this.generation;
    const attempt = ++this.screenAttempt;
    const current = () => generation === this.generation && attempt === this.screenAttempt;
    this.update({ screen: "picking", error: "" });
    let share: ScreenTrack | undefined;
    try {
      const captured = await browserScreen.start(request, options.audio, () => {
        // The browser's own "Stop sharing" bar, or the shared window closed.
        if (share && this.share === share) this.stopScreen();
      });
      if (!current()) { captured?.stop(); return; }
      if (!captured) {
        this.update({ screen: "idle" });
        return;
      }
      share = { stream: captured.stream, track: captured.track, stop: captured.stop };
      this.share = share;
      this.shareBitrate = options.bitrate;
      const audio = captured.audio;
      if (audio) this.shareAudio = { track: audio, stop: () => audio.stop() };
      this.peers.forEach(peer => this.sendScreen(peer));
      this.annotations.startSharing(options.draw);
      this.update({
        screen: "live", screenInfo: captured.info, localScreen: share.stream, watchingOwnScreen: false,
        screenShare: { quality: options.quality, frameRate: options.frameRate }, screenAudio: !!audio,
        // Firefox and Safari share no audio; Chromium only when its picker's box is ticked.
        ...(options.audio && !audio ? { error: voice.t("screenAudioBrowser") } : {}),
      });
      this.syncControls();
      playScreenSound();
    } catch (error) {
      if (!current()) return;
      this.update({ screen: "idle", error: voiceError(error) });
    }
  }

  /** Stops sharing, or closes the picker while it is open. */
  stopScreen = () => {
    if (this.state.screen === "idle" && !this.share) return;
    // Closing the picker shared nothing; leaving the call ends sharing through cleanup, silently.
    if (this.state.screen === "live") playScreenSound();
    const claim = this.screenClaim;
    this.screenClaim = undefined;
    this.endScreen();
    claim?.release();
    this.syncControls();
  };

  /**
   * Adds the computer's audio to the screen we send from the webview. The
   * screen goes on without it when the system cannot capture it.
   */
  private async startScreenAudio(share: ScreenTrack) {
    try {
      const audio = await screenAudio(nativeScreen.audio);
      if (this.share !== share) { audio.stop(); return; }
      this.shareAudio = audio;
      this.peers.forEach(peer => this.sendScreenAudio(peer));
      this.update({ screenAudio: true });
      this.syncControls();
    } catch (error) {
      if (this.share === share) this.update({ error: voiceError(error) });
    }
  }

  /** The same, when the native engine sends our screen (Linux). */
  private async startNativeScreenAudio(current: () => boolean) {
    try {
      await nativeCall.startScreenAudio();
      if (!current() || !this.nativeShare) { void nativeCall.stopScreenAudio().catch(() => {}); return; }
      this.update({ screenAudio: true });
      this.syncControls();
    } catch (error) {
      if (current() && this.nativeShare) this.update({ error: voiceError(error) });
    }
  }

  /** Removes our screen from the call; the capture itself is the claim's. */
  private endScreen() {
    this.screenAttempt++;
    if (this.nativeShare) {
      this.nativeShare = false;
      // Stops the screen's audio too.
      void nativeCall.stopScreen().catch(() => {});
    }
    const share = this.share;
    this.share = undefined;
    const audio = this.shareAudio;
    this.shareAudio = undefined;
    this.peers.forEach(peer => {
      for (const sender of [peer.screenSender, peer.screenAudioSender]) {
        if (!sender) continue;
        try { if (peer.pc.signalingState !== "closed") peer.pc.removeTrack(sender); }
        catch { /* The connection is closing. */ }
      }
      peer.screenSender = undefined;
      peer.screenAudioSender = undefined;
    });
    audio?.stop();
    share?.stop();
    if (this.state.screen !== "idle" || this.state.localScreen || this.state.screenAudio || this.state.screenShare || this.state.watchingOwnScreen) {
      this.update({ screen: "idle", screenInfo: null, localScreen: null, watchingOwnScreen: false, screenAudio: false, screenShare: null });
    }
  }

  private sendScreen(peer: Peer) {
    if (!this.share || peer.screenSender) return;
    peer.screenSender = this.sendVideo(peer, this.share, this.shareBitrate);
    if (peer.screenPaused) void peer.screenSender.replaceTrack(null).catch(() => {});
    this.sendScreenAudio(peer);
  }

  /** The screen's audio goes in the screen's stream: peers know what it is and keep it in sync. */
  private sendScreenAudio(peer: Peer) {
    if (!this.share || !this.shareAudio || peer.screenAudioSender) return;
    peer.screenAudioSender = this.sendVideo(peer, { stream: this.share.stream, track: this.shareAudio.track }, SCREEN_AUDIO_BITRATE);
    if (peer.screenPaused || peer.screenAudioPaused) void peer.screenAudioSender.replaceTrack(null).catch(() => {});
  }

  /**
   * A peer stopped (or resumed) receiving our screen: its senders go empty,
   * so nothing is uploaded to it, without a renegotiation.
   */
  private pauseScreenFor(peer: Peer, paused: boolean) {
    if (!!peer.screenPaused === paused) return;
    peer.screenPaused = paused;
    void peer.screenSender?.replaceTrack(paused ? null : this.share?.track ?? null).catch(() => {});
    this.syncScreenAudioSender(peer);
  }

  /**
   * A peer stopped (or resumed) playing our screen's audio: we stop sending
   * it, so it is neither encoded nor decoded for nothing; the picture goes on.
   */
  private pauseScreenAudioFor(peer: Peer, paused: boolean) {
    if (!!peer.screenAudioPaused === paused) return;
    peer.screenAudioPaused = paused;
    this.syncScreenAudioSender(peer);
  }

  private syncScreenAudioSender(peer: Peer) {
    const off = peer.screenPaused || peer.screenAudioPaused;
    void peer.screenAudioSender?.replaceTrack(off ? null : this.shareAudio?.track ?? null).catch(() => {});
  }

  /**
   * Stops (or resumes) receiving a peer's screen: it stops sending it to us,
   * which saves our connection; the others go on seeing it.
   */
  setScreenPaused = (peerId: string, paused: boolean) => {
    if (!!this.state.pausedScreens[peerId] === paused) return;
    const { [peerId]: _, ...rest } = this.state.pausedScreens;
    this.update({ pausedScreens: paused ? { ...rest, [peerId]: true } : rest });
    this.sendScreenPause(peerId, paused);
    this.applyScreenVolume(peerId);
  };

  /** Shows (or hides) our own screen in the call view; the others go on receiving it. */
  watchOwnScreen = (watching: boolean) => {
    if (this.state.watchingOwnScreen !== watching) this.update({ watchingOwnScreen: watching });
  };

  private sendScreenPause(peerId: string, paused: boolean) {
    try { this.send({ type: "voice.signal", peerId, data: { screenPaused: paused } }); }
    catch { /* Sent again once the connection is back. */ }
  }

  /** The screen expanded in the call view (picture-in-picture shows it first). */
  focusScreen = (peerId: string | null) => {
    if (peerId !== this.state.focusedScreen) this.update({ focusedScreen: peerId });
  };

  /** Whether the computer's audio goes with our next screen share (saved). */
  setShareAudio = (shareAudio: boolean) => {
    savePreference("screenAudio", shareAudio ? "on" : "off");
    this.update({ shareAudio });
  };

  /** Our volume (0 to 1) for someone's screen audio; their voice keeps its own. */
  setScreenVolume = (userId: string, volume: number) => {
    const clamped = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
    const previous = this.state.screenVolumes[userId] ?? DEFAULT_SCREEN_VOLUME;
    // Moving the slider off zero also unmutes, as on any volume control.
    this.saveScreenVolume(userId, { volume: clamped, muted: clamped === 0 ? previous.muted : false });
  };

  toggleScreenMute = (userId: string) => {
    const previous = this.state.screenVolumes[userId] ?? DEFAULT_SCREEN_VOLUME;
    this.saveScreenVolume(userId, { ...previous, muted: !previous.muted });
  };

  private saveScreenVolume(userId: string, setting: ScreenVolume) {
    const screenVolumes = { ...this.state.screenVolumes, [userId]: setting };
    savePreference("screenVolumes", JSON.stringify(screenVolumes));
    this.update({ screenVolumes });
    for (const participant of this.state.participants) {
      if (participant.user.id === userId && participant.peerId !== this.peerId) this.applyScreenVolume(participant.peerId);
    }
  }

  /**
   * Our volume for a peer's screen audio right now: 0 unless its screen is the
   * one in focus. The others keep their volume for when they return to it.
   */
  private screenVolume(peerId: string) {
    // Older clients keep sending a screen we stopped receiving: keep it silent.
    if (this.state.pausedScreens[peerId] || audibleScreen(this.state) !== peerId) return 0;
    const userId = this.state.participants.find(p => p.peerId === peerId)?.user.id;
    return effectiveVolume(userId ? this.state.screenVolumes[userId] : undefined);
  }

  /** Whether a peer's screen audio would be heard; if not, it is not even sent to us. */
  private screenAudible(peerId: string) {
    return !this.state.deafened && this.screenVolume(peerId) * this.state.input.outputVolume > 0;
  }

  /**
   * Asks each person sharing a screen to stop sending us its audio while it
   * would not play here (out of focus, silenced, or we are deafened), and to
   * send it again once it would. Older clients ignore it: their audio still
   * arrives, and stays silent.
   */
  private syncScreenAudio() {
    if (!this.joined || !this.peerId) return;
    const sharing = new Set(this.state.participants.filter(p => p.screen && p.peerId !== this.peerId).map(p => p.peerId));
    for (const peerId of this.screenAudioOff) {
      // Who left forgets what we asked; who just stopped sharing keeps it until it shares again.
      if (!this.state.participants.some(p => p.peerId === peerId)) this.screenAudioOff.delete(peerId);
    }
    for (const peerId of sharing) {
      const off = !this.screenAudible(peerId);
      if (off !== this.screenAudioOff.has(peerId)) this.sendScreenAudioPause(peerId, off);
    }
  }

  private sendScreenAudioPause(peerId: string, paused: boolean) {
    try { this.send({ type: "voice.signal", peerId, data: { screenAudioPaused: paused } }); }
    catch { return; /* Tried again at the next change. */ }
    if (paused) this.screenAudioOff.add(peerId);
    else this.screenAudioOff.delete(peerId);
  }

  /** A new connection on the other side forgets what we asked it. */
  private resendScreenRequests(peerId: string) {
    if (this.state.pausedScreens[peerId]) this.sendScreenPause(peerId, true);
    if (this.screenAudioOff.has(peerId)) this.sendScreenAudioPause(peerId, true);
  }

  /** Applies our volume for a peer's screen audio to what plays it now. */
  private applyScreenVolume(peerId: string) {
    const volume = this.screenVolume(peerId);
    if (this.nativeId !== undefined) {
      if (this.nativeStates.has(peerId)) void nativeCall.setScreenVolume(peerId, volume).catch(() => {});
      return;
    }
    const element = this.peers.get(peerId)?.screenAudio;
    if (!element) return;
    // The engine applies the call's volume itself; here it multiplies.
    const played = volume * this.state.input.outputVolume;
    element.volume = played;
    element.muted = this.state.deafened || played === 0;
    // Silent, it stops playing altogether: the browser stops pulling (and decoding) it.
    if (element.muted) element.pause();
    else if (element.paused) this.playScreenAudio(peerId, element);
  }

  private playScreenAudio(peerId: string, element: HTMLAudioElement) {
    const peer = this.peers.get(peerId);
    void element.play()?.catch(() => {
      if (peer && this.peers.get(peerId) === peer && !element.muted) this.update({ playbackBlocked: true });
    });
  }

  /**
   * Changes the input mode, sensitivity or volumes: saved, and applied to
   * the ongoing call right away.
   */
  setInputSettings = (change: Partial<InputSettings>) => {
    const input = sanitizeInput({ ...this.state.input, ...change });
    saveInputSettings(input);
    this.update({ input });
    const gate = gateSettings(input);
    this.mic?.settings(gate);
    if (this.nativeId !== undefined) {
      void nativeCall.setInputSettings(gate).catch(() => {});
      void nativeCall.setOutputVolume(input.outputVolume).catch(() => {});
    }
    for (const id of this.nativeId !== undefined ? [] : this.peers.keys()) {
      this.applyVoiceVolume(id);
      this.applyScreenVolume(id);
    }
    this.syncPtt();
  };

  /**
   * The microphone level in dBFS (after its volume, before the gate), about
   * every 50 ms while in a call, for the settings meter. Returns the
   * unsubscribe.
   */
  onInputLevel = (listener: (db: number) => void) => {
    this.levelListeners.add(listener);
    if (this.levelListeners.size === 1) {
      this.mic?.onLevel(peak => this.emitLevel(decibels(peak)));
      if (this.nativeId !== undefined) void nativeCall.meter(true).catch(() => {});
    }
    return () => {
      this.levelListeners.delete(listener);
      if (this.levelListeners.size) return;
      this.mic?.onLevel(null);
      if (this.nativeId !== undefined) void nativeCall.meter(false).catch(() => {});
    };
  };

  private emitLevel(db: number) {
    this.levelListeners.forEach(listener => listener(db));
  }

  /** Binds the push-to-talk shortcut while in a call in that mode, and releases it otherwise. */
  private syncPtt() {
    const shortcut = this.state.channel && this.mediaReady && this.state.input.mode === "ptt" ? this.state.input.shortcut : "";
    if (shortcut === this.pttShortcut) return;
    const previous = this.pttShortcut;
    this.pttShortcut = shortcut;
    const attempt = ++this.pttAttempt;
    this.pttHeld = { global: false, window: false };
    this.syncTalking();
    if (this.state.pttTrigger !== null || this.state.pttError) this.update({ pttTrigger: null, pttError: "" });
    if (!nativePtt.available()) return;
    if (!shortcut) {
      if (previous) void nativePtt.unbind().catch(() => {});
      return;
    }
    void nativePtt.bind(shortcut, pressed => {
      if (attempt !== this.pttAttempt) return;
      this.pttHeld.global = pressed;
      this.syncTalking();
    }).then(
      binding => { if (attempt === this.pttAttempt) this.update({ pttTrigger: binding.trigger }); },
      error => { if (attempt === this.pttAttempt) this.update({ pttError: nativeErrorMessage(error) }); },
    );
  }

  /** The window's own keys: push-to-talk while it has the focus, wherever the global one fails. */
  private pttKeyDown = (event: KeyboardEvent) => {
    if (!this.pttShortcut || event.repeat || acceleratorFrom(event) !== this.pttShortcut) return;
    this.pttHeld.window = true;
    this.syncTalking();
  };
  private pttKeyUp = (event: KeyboardEvent) => {
    if (!this.pttShortcut || event.code !== acceleratorKey(this.pttShortcut)) return;
    this.pttHeld.window = false;
    this.syncTalking();
  };
  /** The window loses the focus: its keyup would never come. */
  private pttBlur = () => {
    if (!this.pttHeld.window) return;
    this.pttHeld.window = false;
    this.syncTalking();
  };

  private syncTalking() {
    const talking = this.pttHeld.global || this.pttHeld.window;
    if (talking === this.state.talking) return;
    this.update({ talking });
    this.mic?.hold(talking);
    if (this.nativeId !== undefined) void nativeCall.pushToTalk(talking).catch(() => {});
  }

  /** Our volume (0 to 2) for someone's voice; their screen audio keeps its own. */
  setVoiceVolume = (userId: string, volume: number) => {
    const clamped = Number.isFinite(volume) ? Math.min(MAX_VOICE_VOLUME, Math.max(0, volume)) : 1;
    const previous = this.state.voiceVolumes[userId] ?? DEFAULT_VOICE_VOLUME;
    this.saveVoiceVolume(userId, { ...previous, volume: clamped });
  };

  /** Silences someone's voice for us only; nobody is told. */
  toggleVoiceMute = (userId: string) => {
    const previous = this.state.voiceVolumes[userId] ?? DEFAULT_VOICE_VOLUME;
    this.saveVoiceVolume(userId, { ...previous, muted: !previous.muted });
  };

  private saveVoiceVolume(userId: string, setting: VoiceVolume) {
    const voiceVolumes = { ...this.state.voiceVolumes, [userId]: setting };
    savePreference("voiceVolumes", JSON.stringify(voiceVolumes));
    this.update({ voiceVolumes });
    for (const participant of this.state.participants) {
      if (participant.user.id === userId && participant.peerId !== this.peerId) this.applyVoiceVolume(participant.peerId);
    }
  }

  /**
   * What a peer's voice plays at for us: 0 while we silenced them or the
   * moderation did (a modified app could keep sending it), else our volume.
   */
  private voiceLevel(peerId: string) {
    const participant = this.state.participants.find(p => p.peerId === peerId);
    if (!participant) return 1;
    if (participant.serverMuted) return 0;
    return effectiveVolume(this.state.voiceVolumes[participant.user.id]);
  }

  /** Applies our volume for a peer's voice to what plays it now. */
  private applyVoiceVolume(peerId: string) {
    const level = this.voiceLevel(peerId);
    if (this.nativeId !== undefined) {
      if (this.nativeStates.has(peerId)) void nativeCall.setVoiceVolume(peerId, level).catch(() => {});
      return;
    }
    // The engine applies the call's volume itself; here it multiplies.
    const volume = level * this.state.input.outputVolume;
    const peer = this.peers.get(peerId);
    if (!peer) return;
    peer.audio.muted = this.state.deafened || volume === 0;
    if (volume <= 1 || !peer.voice || !this.context) {
      if (peer.boost) this.endBoost(peer);
      peer.audio.volume = Math.min(1, volume);
      return;
    }
    // A media element plays at most 100%: above it, the voice goes through a gain.
    if (!peer.boost) {
      const source = this.context.createMediaStreamSource(peer.voice);
      const gain = this.context.createGain();
      const output = this.context.createMediaStreamDestination();
      source.connect(gain).connect(output);
      // Chromium only feeds a received stream to Web Audio while an element plays it.
      const keepalive = new Audio();
      keepalive.muted = true;
      keepalive.srcObject = peer.voice;
      void keepalive.play().catch(() => {});
      peer.boost = { source, gain, keepalive };
      peer.audio.srcObject = output.stream;
      void peer.audio.play().catch(() => {});
    }
    peer.boost.gain.gain.value = volume;
    peer.audio.volume = 1;
  }

  private endBoost(peer: Peer) {
    if (!peer.boost) return;
    peer.boost.source.disconnect();
    peer.boost.gain.disconnect();
    peer.boost.keepalive.pause();
    peer.boost.keepalive.srcObject = null;
    peer.boost = undefined;
    if (peer.voice) {
      peer.audio.srcObject = peer.voice;
      void peer.audio.play().catch(() => {});
    }
  }

  private sendCamera(peer: Peer) {
    if (!this.cameraShare || peer.cameraSender) return;
    peer.cameraSender = this.sendVideo(peer, this.cameraShare, CAMERA_QUALITIES[this.state.cameraQuality].bitrate);
  }

  /** Adds a video track to a peer (renegotiating it), capped to `bitrate`. */
  private sendVideo(peer: Peer, video: { stream: MediaStream; track: MediaStreamTrack }, bitrate: number) {
    const sender = peer.pc.addTrack(video.track, video.stream);
    void (async () => {
      try {
        const parameters = sender.getParameters();
        if (!parameters.encodings?.length) return;
        parameters.encodings[0].maxBitrate = bitrate;
        await sender.setParameters(parameters);
      } catch { /* The default bitrate also works. */ }
    })();
    return sender;
  }

  /** Our streams, named for the peer (browsers cannot choose stream IDs). */
  private streamNames(): Record<string, VideoSource> {
    const names: Record<string, VideoSource> = {};
    if (this.share) names[this.share.stream.id] = "screen";
    if (this.cameraShare) names[this.cameraShare.stream.id] = "camera";
    return names;
  }

  private describe(pc: RTCPeerConnection): SignalPayload {
    return { description: pc.localDescription!.toJSON(), streams: this.streamNames() };
  }

  setCamera = (cameraId: string) => {
    savePreference("camera", cameraId);
    const cameraLabel = this.state.cameras.find(camera => camera.deviceId === cameraId)?.label ?? "";
    savePreference("cameraLabel", cameraLabel);
    // A camera picked from the list is there; the default one is checked on the next refresh.
    const cameraPresence = cameraId && cameraLabel ? "ready" : this.state.cameraPresence === "missing" ? "unknown" : this.state.cameraPresence;
    this.update({ cameraId, cameraLabel, cameraPresence, cameraError: "" });
    this.watchCameras();
    if (this.state.camera !== "idle") this.restartCamera();
  };

  setCameraQuality = (cameraQuality: CameraQuality) => {
    if (!(cameraQuality in CAMERA_QUALITIES)) return;
    savePreference("cameraQuality", cameraQuality);
    this.update({ cameraQuality });
    if (this.state.camera !== "idle") this.restartCamera();
  };

  /** Webcams to choose from (asking for camera access on Linux). */
  refreshCameras = async () => {
    try { await this.listCameras(); }
    catch (error) { this.update({ cameraError: cameraError(error) }); }
  };

  /** Reads the webcams, and whether the chosen one (or any) is there. */
  private async listCameras() {
    try {
      let cameras: CameraOption[];
      let found: number;
      if (this.state.native || await nativeCamera.supported().catch(() => false)) {
        cameras = (await nativeCamera.devices()).map(device => ({ deviceId: device.id, label: device.name }));
        found = cameras.length;
      } else {
        const inputs = (await navigator.mediaDevices?.enumerateDevices() ?? []).filter(device => device.kind === "videoinput");
        found = inputs.length;
        cameras = inputs.filter(device => device.deviceId)
          .map((device, index) => ({ deviceId: device.deviceId, label: device.label || voice.t("webcamN", { n: index + 1 }) }));
      }
      const chosen = cameras.find(camera => camera.deviceId === this.state.cameraId);
      // Before camera access the browser hides the IDs: a chosen one can't be told missing then.
      const hidden = found > 0 && !cameras.length;
      const cameraPresence: CameraPresence = !found ? "none"
        : hidden ? (this.state.cameraPresence === "missing" ? "missing" : "ready")
        : this.state.cameraId && !chosen ? "missing" : "ready";
      const next: Partial<VoiceState> = { cameras, cameraPresence };
      // The webcam is back (or another is there): its old error no longer applies.
      if (cameraPresence === "ready" && this.cameraDimmed) next.cameraError = "";
      if (chosen && chosen.label !== this.state.cameraLabel) {
        savePreference("cameraLabel", chosen.label);
        next.cameraLabel = chosen.label;
      }
      this.update(next);
    } finally { this.watchCameras(); }
  }

  /** No webcam to turn on: none at all, or the chosen one is gone. */
  private get cameraDimmed() {
    return this.state.cameraPresence === "none" || this.state.cameraPresence === "missing";
  }

  /** Looks for a webcam every few seconds while the button is dimmed in a call. */
  private watchCameras() {
    const dimmed = this.joined && this.cameraDimmed;
    if (dimmed && !this.cameraWatch) this.cameraWatch = setInterval(() => void this.listCameras().catch(() => {}), CAMERA_WATCH_MS);
    if (!dimmed && this.cameraWatch) {
      clearInterval(this.cameraWatch);
      this.cameraWatch = undefined;
    }
  }

  /** The webcam failed: dims the button when it's not there, else keeps why. */
  private cameraFailed(error: unknown) {
    const name = typeof error === "object" && error !== null && "name" in error ? String(error.name) : "";
    const cameraPresence: CameraPresence | undefined = name === "NotFoundError" ? "none"
      : name === "OverconstrainedError" ? (this.state.cameraId ? "missing" : "none") : undefined;
    this.update({ cameraError: cameraError(error), ...(cameraPresence ? { cameraPresence } : {}) });
    // The native engine only says so in words: the device list tells.
    if (cameraPresence) this.watchCameras();
    else void this.listCameras().catch(() => {});
  }

  /** Applies a new camera or quality: the others keep seeing the camera on. */
  private restartCamera() {
    this.endCamera();
    void this.startCamera();
  }

  /**
   * Turns our webcam on for everyone in the call: a video track on the
   * webview's peer connections, or the native engine's camera track.
   */
  startCamera = async () => {
    if (!this.joined || this.state.camera !== "idle") return;
    // Dimmed: look again first, in case the webcam is back.
    if (this.cameraDimmed) {
      await this.refreshCameras();
      if (this.cameraDimmed || !this.joined || this.state.camera !== "idle") return;
    }
    const generation = this.generation;
    const attempt = ++this.cameraAttempt;
    const quality = CAMERA_QUALITIES[this.state.cameraQuality];
    const current = () => generation === this.generation && attempt === this.cameraAttempt;
    this.update({ camera: "starting", cameraError: "" });
    try {
      if (this.nativeId !== undefined) {
        const claim: CameraClaim = nativeCamera.claim(() => {
          if (this.cameraClaim !== claim) return;
          this.cameraClaim = undefined;
          this.endCamera();
          this.update({ cameraError: voice.t("cameraTakenByTest") });
          this.syncControls();
        });
        this.cameraClaim = claim;
        const info = await nativeCamera.startForCall(this.state.cameraId, quality.height);
        if (!current()) { nativeCamera.releaseLate(); return; }
        this.nativeCamera = true;
        await nativeCall.startCamera(Math.min(CAMERA_FRAME_RATE, Math.round(info.frameRate) || CAMERA_FRAME_RATE), quality.bitrate);
        if (!current()) { void nativeCall.stopCamera().catch(() => {}); return; }
        this.update({ camera: "live", localCamera: { pull: nativeCamera.frame } });
      } else {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error(voice.t("cameraUnavailableHere"));
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            ...(this.state.cameraId ? { deviceId: { exact: this.state.cameraId } } : {}),
            width: { ideal: quality.width }, height: { ideal: quality.height },
            frameRate: { ideal: CAMERA_FRAME_RATE, max: CAMERA_FRAME_RATE },
          },
        });
        if (!current()) { stopStream(stream); return; }
        const track = stream.getVideoTracks()[0];
        if (!track) { stopStream(stream); throw new Error(voice.t("cameraNoTrack")); }
        // Favors smooth motion over detail when the bandwidth is short.
        track.contentHint = "motion";
        track.onended = () => {
          if (this.cameraShare?.track !== track) return;
          this.stopCamera();
          this.cameraFailed(voice.t("cameraLost"));
        };
        this.cameraShare = { stream, track };
        this.peers.forEach(peer => this.sendCamera(peer));
        this.update({ camera: "live", localCamera: stream });
      }
      this.syncControls();
    } catch (error) {
      if (!current()) return;
      this.endCamera();
      this.cameraFailed(error);
      this.syncControls();
    }
  };

  stopCamera = () => {
    if (this.state.camera === "idle" && !this.cameraShare && !this.cameraClaim) return;
    this.endCamera();
    this.syncControls();
  };

  /** Removes our webcam from the call and releases it. */
  private endCamera() {
    this.cameraAttempt++;
    if (this.nativeCamera) {
      this.nativeCamera = false;
      void nativeCall.stopCamera().catch(() => {});
    }
    const claim = this.cameraClaim;
    this.cameraClaim = undefined;
    claim?.release();
    const share = this.cameraShare;
    this.cameraShare = undefined;
    this.peers.forEach(peer => {
      if (!peer.cameraSender) return;
      try { if (peer.pc.signalingState !== "closed") peer.pc.removeTrack(peer.cameraSender); }
      catch { /* The connection is closing. */ }
      peer.cameraSender = undefined;
    });
    if (share) {
      share.track.onended = null;
      stopStream(share.stream);
    }
    if (this.state.camera !== "idle" || this.state.localCamera) this.update({ camera: "idle", localCamera: null });
  }

  /** Sets (or, without a value, removes) the round trip to a peer. */
  private peerLatency(id: string, ms?: number | null) {
    const { [id]: previous, ...rest } = this.latency.peers;
    if (typeof ms === "number") { if (ms !== previous) this.setLatency({ peers: { ...rest, [id]: ms } }); }
    else if (previous !== undefined) this.setLatency({ peers: rest });
  }

  /** Sets (or, without one, removes) how the media reaches a peer. */
  private peerRoute(id: string, route?: ConnectionRoute | null) {
    const { [id]: previous, ...rest } = this.latency.routes;
    if (route) {
      if (route.family !== previous?.family || route.relay !== previous?.relay) this.setLatency({ routes: { ...rest, [id]: route } });
    } else if (previous) this.setLatency({ routes: rest });
  }

  /** Reads every webview peer connection's round trip and route. */
  private async measureLatency() {
    await Promise.all([...this.peers].map(async ([id, peer]) => {
      try {
        const stats = await peer.pc.getStats();
        if (this.peers.get(id) !== peer) return;
        const ms = roundTripMs(stats);
        if (ms !== null) this.peerLatency(id, ms);
        this.peerRoute(id, connectionRoute(stats));
      } catch { /* The connection is closing. */ }
    }));
  }

  /** Sets (or, without a feed, removes) a peer's received video. */
  private remoteVideo(source: VideoSource, id: string, feed?: VideoFeed) {
    const key = source === "camera" ? "remoteCameras" : "remoteScreens";
    const { [id]: previous, ...rest } = this.state[key];
    if (feed) this.update({ [key]: { ...rest, [id]: feed } });
    else if (previous) this.update({ [key]: rest });
  }

  /** What the native engine reports about the call. */
  private nativeEvent(event: CallEvent) {
    switch (event.type) {
      case "signal":
        if (!this.nativeStates.has(event.peerId)) return;
        try { this.send({ type: "voice.signal", peerId: event.peerId, data: event.data }); }
        catch { /* Connection recovery rebuilds peers. */ }
        return;
      case "peerState": {
        const id = event.peerId;
        if (!this.nativeStates.has(id)) return;
        this.nativeStates.set(id, event.state);
        const timer = this.nativeTimers.get(id);
        if (event.state === "connected") {
          clearTimeout(timer);
          this.nativeTimers.delete(id);
          this.resendScreenRequests(id);
          // The engine forgets a peer's volumes when its connection closes.
          this.applyVoiceVolume(id);
          this.applyScreenVolume(id);
        } else if ((event.state === "failed" || event.state === "disconnected") && !timer) {
          // The engine restarts ICE itself; give it the browser's grace period.
          this.nativeTimers.set(id, setTimeout(() => {
            if (this.nativeStates.has(id)) this.fail(voice.t("audioRestoreFailed"));
          }, 20_000));
        }
        this.connectionState();
        return;
      }
      case "latency":
        if (this.nativeStates.has(event.peerId)) this.peerLatency(event.peerId, event.ms);
        return;
      case "route":
        if (this.nativeStates.has(event.peerId)) this.peerRoute(event.peerId, event.route);
        return;
      case "speaking":
        this.setSpeaking(event.peerIds);
        return;
      case "inputLevel":
        this.emitLevel(event.db);
        return;
      case "video": {
        const { peerId: id, source } = event;
        const live = event.active && this.nativeStates.has(id);
        this.remoteVideo(source, id, live ? { pull: () => nativeCall.frame(id, source) } : undefined);
        return;
      }
      case "videoEnded":
        if (event.source === "screen") {
          if (!this.nativeShare) return;
          this.stopScreen();
          this.update({ error: event.message });
        } else {
          if (!this.nativeCamera) return;
          this.stopCamera();
          this.cameraFailed(event.message);
        }
        return;
      case "error":
        this.fail(event.message);
    }
  }

  private nativePeers(ids: Set<string>) {
    for (const id of [...this.nativeStates.keys()]) {
      if (ids.has(id)) continue;
      this.nativeStates.delete(id);
      clearTimeout(this.nativeTimers.get(id));
      this.nativeTimers.delete(id);
      this.peerLatency(id);
      this.peerRoute(id);
      this.remoteVideo("screen", id);
      this.remoteVideo("camera", id);
    }
    for (const id of ids) if (!this.nativeStates.has(id)) this.nativeStates.set(id, "new");
    void nativeCall.peers(this.peerId, [...ids]).catch(error => this.fail(voiceError(error)));
  }

  private remoteTrack(id: string, peer: Peer, track: MediaStreamTrack, source: VideoSource) {
    const stream = new MediaStream([track]);
    const key = source === "camera" ? "remoteCameras" : "remoteScreens";
    track.onended = () => {
      if (this.state[key][id] === stream) this.remoteVideo(source, id);
    };
    if (this.peers.get(id) === peer) this.remoteVideo(source, id, stream);
  }

  setInput = async (inputId: string) => {
    if (this.state.deviceBusy) return;
    const generation = this.generation;
    this.update({ deviceBusy: true });
    try {
      if (this.nativeId !== undefined) {
        await nativeCall.setInput(inputId);
        if (generation !== this.generation) return;
      } else if (this.mic) {
        if (!await this.reopenMic(inputId, generation)) return;
      }
      try { localStorage.setItem("noxxie.voice.input", inputId); } catch { /* Optional preference. */ }
      this.update({ inputId, error: "" });
    } catch (error) {
      if (generation === this.generation) this.update({ error: voiceError(error) });
    } finally { this.deviceDone(generation); }
  };

  /**
   * Opens the microphone again (another device, or other processing) and
   * sends it to every peer in place of the current one. False when the call
   * was left meanwhile.
   */
  private async reopenMic(inputId: string, generation: number) {
    const next = await this.openMic(inputId, generation);
    if (!next) return false;
    const previous = this.mic;
    this.useMic(next);
    try {
      await Promise.all([...this.peers.values()].map(peer =>
        peer.pc.getSenders().find(sender => sender.track?.kind === "audio")?.replaceTrack(next.stream.getAudioTracks()[0])));
    } finally { previous?.stop(); }
    if (generation !== this.generation) return false;
    this.analyse(this.peerId, next.stream);
    return true;
  }

  /** Ends a device change; processing switched meanwhile applies now. */
  private deviceDone(generation: number) {
    if (generation !== this.generation) return;
    this.update({ deviceBusy: false });
    if (this.processingPending) {
      this.processingPending = false;
      void this.setProcessing({});
    }
  }

  /**
   * Turns echo cancellation, noise suppression or automatic gain on or off:
   * saved, and applied to the ongoing call right away. The native engine
   * switches from its next block; WebView2 only applies them when the
   * microphone opens, so it is reopened (a moment of silence).
   */
  setProcessing = async (change: Partial<AudioProcessing>) => {
    const processing = { ...audioProcessing(), ...change };
    saveAudioProcessing(processing);
    if (this.nativeId !== undefined) {
      await nativeCall.setProcessing(processing).catch(() => {});
      return;
    }
    if (!this.mic) return;
    // A device change in progress may have opened with the old switches.
    if (this.state.deviceBusy) { this.processingPending = true; return; }
    const generation = this.generation;
    this.update({ deviceBusy: true });
    try {
      await this.reopenMic(this.state.inputId, generation);
    } catch (error) {
      if (generation === this.generation) this.update({ error: voiceError(error) });
    } finally { this.deviceDone(generation); }
  };

  setOutput = async (outputId: string) => {
    if (this.state.deviceBusy) return;
    this.update({ deviceBusy: true });
    try {
      if (this.nativeId !== undefined) await nativeCall.setOutput(outputId);
      else {
        await Promise.all([...this.peers.values()].flatMap(peer =>
          [peer.audio, peer.screenAudio].filter(audio => !!audio).map(audio => this.sink(audio, outputId))));
      }
      try { localStorage.setItem("noxxie.voice.output", outputId); } catch { /* Optional preference. */ }
      this.update({ outputId, error: "" });
    } catch (error) { this.update({ error: voiceError(error) }); }
    finally { this.update({ deviceBusy: false }); }
  };

  private async sink(audio: HTMLAudioElement, id: string) {
    if ("setSinkId" in audio) await audio.setSinkId(id);
    else if (id) throw new Error(voice.t("defaultOutputOnlySelect"));
  }

  resumePlayback = async () => {
    try {
      await this.context?.resume();
      await Promise.all([...this.peers.values()].flatMap(peer => [peer.audio.play(), ...(peer.screenAudio && !peer.screenAudio.muted ? [peer.screenAudio.play()] : [])]));
      this.update({ playbackBlocked: false });
    } catch { this.update({ error: voice.t("playbackFailed") }); }
  };

  private event(event: RealtimeEvent) {
    const channel = this.state.channel;
    if (event.type === "ready" && this.state.status === "reconnecting" && channel) void this.join(channel);
    if (!channel) return;
    if (event.type === "error" && event.operation === "voice.join") this.fail(event.message);
    if (event.type === "voice.left" && event.channelId === channel.id && this.joined) {
      this.leave();
      if (event.reason === "replaced") this.update({ error: voice.t("callReplaced") });
      if (event.reason === "moved") {
        void this.join(event.to);
        this.notify(voice.t("movedYou", { name: event.by.name, room: event.to.name }));
      }
      if (event.reason === "disconnected") {
        playLeaveSound();
        this.notify(voice.t("disconnectedYou", { name: event.by.name }));
      }
    }
    if (event.type === "voice.joined" && event.channelId === channel.id && this.mediaReady) {
      this.peerId = event.peerId;
      this.joined = true;
      // Same cue the others in the call hear; automatic reconnects stay silent.
      if (this.announceJoin && !this.state.deafened) playVoiceConnectSound();
      this.announceJoin = false;
      this.update({ peerId: event.peerId });
      // The webview lists webcams without asking; Linux's portal would ask, so it waits for the camera button.
      if (!this.state.native) void this.listCameras().catch(() => {});
      if (this.stream) this.analyse(this.peerId, this.stream);
      this.participants(event.participants);
      if (this.nativeId === undefined && !this.latencyTimer) {
        this.latencyTimer = setInterval(() => void this.measureLatency(), LATENCY_EVERY_MS);
      }
    }
    if (event.type === "voice.participants" && event.channelId === channel.id && this.joined) this.participants(event.participants);
    if (event.type === "voice.signal" && event.channelId === channel.id && this.joined && typeof event.data.screenPaused === "boolean") {
      this.pausedBy(event.peerId, event.data.screenPaused);
    }
    if (event.type === "voice.signal" && event.channelId === channel.id && this.joined && this.nativeId !== undefined) {
      if (!this.nativeStates.has(event.peerId)) return;
      void nativeCall.signal(event.peerId, event.data).catch(error => this.fail(voice.t("negotiationFailed", { error: voiceError(error) })));
      return;
    }
    if (event.type === "voice.signal" && event.channelId === channel.id && this.joined) {
      const peer = this.peers.get(event.peerId);
      if (!peer) return;
      peer.queue = peer.queue.then(() => this.signal(event.peerId, peer, event.data)).catch(error => {
        if (this.peers.get(event.peerId) === peer) this.fail(voice.t("negotiationFailed", { error: voiceError(error) }));
      });
    }
  }

  /** Follows who stopped receiving our screen, to count who watches it. */
  private pausedBy(peerId: string, paused: boolean) {
    if (!!this.state.screenPausedBy[peerId] === paused) return;
    const { [peerId]: _, ...rest } = this.state.screenPausedBy;
    this.update({ screenPausedBy: paused ? { ...rest, [peerId]: true } : rest });
  }

  private participants(participants: VoiceParticipant[]) {
    const serverMuted = !!participants.find(p => p.peerId === this.peerId)?.serverMuted;
    const silenced = serverMuted && !this.state.serverMuted;
    const freed = !serverMuted && this.state.serverMuted;
    this.update({ participants, serverMuted });
    // Before any new peer: a silenced microphone never reaches it.
    if (silenced || freed) this.applyMic();
    if (silenced) this.notify(voice.t("moderationMutedYou"));
    if (freed) this.notify(voice.t("moderationFreedYou"));
    for (const id of Object.keys(this.state.screenPausedBy)) {
      if (!participants.some(p => p.peerId === id)) this.pausedBy(id, false);
    }
    // A screen that ended (or a peer that left) comes back unpaused next time.
    const paused = Object.keys(this.state.pausedScreens);
    const ended = paused.filter(id => !participants.some(p => p.peerId === id && p.screen));
    if (ended.length) {
      const pausedScreens = { ...this.state.pausedScreens };
      for (const id of ended) {
        delete pausedScreens[id];
        if (participants.some(p => p.peerId === id)) this.sendScreenPause(id, false);
      }
      this.update({ pausedScreens });
    }
    const ids = new Set(participants.filter(p => p.peerId !== this.peerId).map(p => p.peerId));
    if (this.nativeId !== undefined) {
      this.nativePeers(ids);
      ids.forEach(id => { this.applyVoiceVolume(id); this.applyScreenVolume(id); });
      this.connectionState();
      return;
    }
    for (const id of this.peers.keys()) if (!ids.has(id)) this.removePeer(id);
    for (const id of ids) if (!this.peers.has(id)) this.addPeer(id);
    // Someone may have been silenced or freed by the moderation.
    ids.forEach(id => this.applyVoiceVolume(id));
    this.connectionState();
  }

  private addPeer(id: string) {
    if (!this.stream) return;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const audio = new Audio();
    audio.autoplay = true;
    audio.muted = this.state.deafened;
    const peer: Peer = { pc, audio, streams: {}, makingOffer: false, ignoreOffer: false, settingAnswer: false, candidates: [], queue: Promise.resolve() };
    this.peers.set(id, peer);
    pc.onicecandidate = event => {
      if (event.candidate && this.peers.get(id) === peer) {
        try { this.send({ type: "voice.signal", peerId: id, data: { candidate: event.candidate.toJSON() } }); }
        catch { /* Connection recovery rebuilds peers. */ }
      }
    };
    pc.onnegotiationneeded = async () => {
      // Elect one initial offerer per pair. This avoids simultaneous initial
      // ICE gathering/rollback (particularly problematic for relay candidates).
      // Later renegotiation still uses the polite/impolite collision handling.
      if (!pc.remoteDescription && this.peerId > id) return;
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        if (this.peers.get(id) !== peer) return;
        this.send({ type: "voice.signal", peerId: id, data: this.describe(pc) });
      } catch (error) {
        if (this.peers.get(id) === peer && pc.signalingState !== "closed") this.fail(voiceError(error));
      } finally { peer.makingOffer = false; }
    };
    pc.ontrack = event => {
      if (this.peers.get(id) !== peer) return;
      // Screens and cameras come in their own streams; audio stays as before.
      if (event.track.kind === "video") {
        this.remoteTrack(id, peer, event.track, videoSource(event.streams[0]?.id ?? "", peer.streams));
        return;
      }
      if (isScreenAudio(event.streams[0]?.id ?? "", peer.streams)) {
        this.remoteScreenAudio(id, peer, event.track);
        return;
      }
      const stream = event.streams[0] || new MediaStream([event.track]);
      this.endBoost(peer);
      peer.voice = stream;
      audio.srcObject = stream;
      this.applyVoiceVolume(id);
      this.analyse(id, stream);
      void this.sink(audio, this.state.outputId).catch(() => {
        this.update({ error: voice.t("outputFallback"), outputId: "" });
        return this.sink(audio, "").catch(() => {});
      });
      void audio.play().catch(() => {
        if (this.peers.get(id) === peer) this.update({ playbackBlocked: true });
      });
    };
    pc.onconnectionstatechange = () => {
      if (this.peers.get(id) !== peer) return;
      if (pc.connectionState === "connected") {
        clearTimeout(peer.timer);
        peer.timer = undefined;
        // A new connection on the other side forgets what we asked it.
        this.resendScreenRequests(id);
      }
      if ((pc.connectionState === "failed" || pc.connectionState === "disconnected") && !peer.timer) {
        pc.restartIce();
        peer.timer = setTimeout(() => {
          if (this.peers.get(id) === peer) this.fail(voice.t("audioRestoreFailed"));
        }, 20_000);
      }
      this.connectionState();
    };
    this.stream.getTracks().forEach(track => pc.addTrack(track, this.stream!));
    this.sendScreen(peer);
    this.sendCamera(peer);
  }

  /** Plays a peer's screen audio on its own element, at our volume for that person. */
  private remoteScreenAudio(id: string, peer: Peer, track: MediaStreamTrack) {
    const element = peer.screenAudio ?? new Audio();
    element.autoplay = true;
    element.srcObject = new MediaStream([track]);
    peer.screenAudio = element;
    void this.sink(element, this.state.outputId).catch(() => this.sink(element, "").catch(() => {}));
    // Plays it only while it is heard (the screen in focus).
    this.applyScreenVolume(id);
  }

  private async signal(id: string, peer: Peer, data: SignalPayload) {
    if (this.peers.get(id) !== peer) return;
    const pc = peer.pc;
    if (typeof data.screenPaused === "boolean") { this.pauseScreenFor(peer, data.screenPaused); return; }
    if (typeof data.screenAudioPaused === "boolean") { this.pauseScreenAudioFor(peer, data.screenAudioPaused); return; }
    // Before the description: its tracks arrive while it is applied.
    if (data.streams) peer.streams = { ...peer.streams, ...data.streams };
    if (data.description) {
      const readyForOffer = !peer.makingOffer && (pc.signalingState === "stable" || peer.settingAnswer);
      const collision = data.description.type === "offer" && !readyForOffer;
      const polite = this.peerId > id;
      peer.ignoreOffer = !polite && collision;
      if (peer.ignoreOffer) return;
      // Modern WebRTC automatically rolls back a colliding local offer for the polite peer.
      peer.settingAnswer = data.description.type === "answer";
      const description = data.description.sdp
        ? { ...data.description, sdp: opusStereo(data.description.sdp) }
        : data.description;
      try { await pc.setRemoteDescription(description); }
      finally { peer.settingAnswer = false; }
      for (const candidate of peer.candidates.splice(0)) {
        // Candidates from a rolled-back offer may belong to an obsolete ICE
        // generation; retain candidates that match the accepted description.
        if (candidate.usernameFragment && !pc.remoteDescription?.sdp.includes(`a=ice-ufrag:${candidate.usernameFragment}\r\n`)) continue;
        await pc.addIceCandidate(candidate);
      }
      if (data.description.type === "offer") {
        await pc.setLocalDescription();
        if (this.peers.get(id) === peer) this.send({ type: "voice.signal", peerId: id, data: this.describe(pc) });
      }
    } else if (data.candidate) {
      if (pc.remoteDescription) {
        try { await pc.addIceCandidate(data.candidate); }
        catch (error) { if (!peer.ignoreOffer) throw error; }
      } else peer.candidates.push(data.candidate);
    }
  }

  private connectionState() {
    if (!this.joined) return;
    const connected = this.nativeId !== undefined
      ? [...this.nativeStates.values()].every(state => state === "connected")
      : [...this.peers.values()].every(peer => peer.pc.connectionState === "connected");
    if (connected) {
      clearTimeout(this.deadline);
      this.deadline = undefined;
      this.update({ status: "connected" });
    } else {
      this.update({ status: "connecting" });
      if (!this.deadline) this.deadline = setTimeout(() => this.fail(voice.t("peersFailed")), 30_000);
    }
  }

  private analyse(id: string, stream: MediaStream) {
    this.removeAnalyser(id);
    if (!this.context) return;
    const source = this.context.createMediaStreamSource(stream);
    const analyser = this.context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    // Read into the same buffer every 150 ms instead of allocating one each time.
    this.analysers.set(id, { source, analyser, samples: new Float32Array(analyser.fftSize) });
    if (!this.meter) this.meter = setInterval(() => {
      const speaking: string[] = [];
      this.analysers.forEach(({ analyser, samples }, peerId) => {
        if (peerId === this.peerId && (this.state.muted || this.state.deafened)) return;
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const value of samples) sum += value * value;
        const rms = Math.sqrt(sum / samples.length);
        if (rms > 0.015) speaking.push(peerId);
      });
      this.setSpeaking(speaking);
    }, 150);
  }

  private removeAnalyser(id: string) {
    const entry = this.analysers.get(id);
    entry?.source.disconnect();
    entry?.analyser.disconnect();
    this.analysers.delete(id);
  }
  private removePeer(id: string) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    clearTimeout(peer.timer);
    peer.pc.ontrack = null;
    peer.pc.onicecandidate = null;
    peer.pc.onnegotiationneeded = null;
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    peer.voice = undefined;
    this.endBoost(peer);
    peer.audio.pause();
    peer.audio.srcObject = null;
    peer.screenAudio?.pause();
    if (peer.screenAudio) peer.screenAudio.srcObject = null;
    this.removeAnalyser(id);
    this.peerLatency(id);
    this.peerRoute(id);
    this.remoteVideo("screen", id);
    this.remoteVideo("camera", id);
  }
  private cleanup() {
    this.annotations.reset();
    // Sharing ends with the call; the voice.leave (or the lost socket)
    // already tells the others.
    const claim = this.screenClaim;
    this.screenClaim = undefined;
    this.endScreen();
    claim?.release();
    this.endCamera();
    this.generation++;
    this.joined = false;
    this.processingPending = false;
    this.watchCameras();
    if (this.state.cameraError) this.update({ cameraError: "" });
    clearTimeout(this.deadline);
    this.deadline = undefined;
    clearInterval(this.meter);
    this.meter = undefined;
    clearInterval(this.latencyTimer);
    this.latencyTimer = undefined;
    for (const id of this.peers.keys()) this.removePeer(id);
    for (const id of this.analysers.keys()) this.removeAnalyser(id);
    if (this.nativeId !== undefined) void nativeCall.leave(this.nativeId).catch(() => {});
    this.nativeId = undefined;
    this.nativeTimers.forEach(timer => clearTimeout(timer));
    this.nativeTimers.clear();
    this.nativeStates.clear();
    this.screenAudioOff.clear();
    if (Object.keys(this.state.remoteScreens).length) this.update({ remoteScreens: {} });
    if (Object.keys(this.state.pausedScreens).length) this.update({ pausedScreens: {} });
    if (Object.keys(this.state.screenPausedBy).length) this.update({ screenPausedBy: {} });
    if (Object.keys(this.state.remoteCameras).length) this.update({ remoteCameras: {} });
    if (Object.keys(this.latency.peers).length) this.setLatency({ peers: {} });
    if (Object.keys(this.latency.routes).length) this.setLatency({ routes: {} });
    this.mic?.stop();
    this.mic = undefined;
    this.stream = undefined;
    this.syncPtt();
    void this.context?.close().catch(() => {});
    this.context = undefined;
  }
}
