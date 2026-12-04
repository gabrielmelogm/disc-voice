import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeCommand, RealtimeEvent } from "@noxxie/shared";
import { api } from "./api";
import { nativeCall, type CallEvent } from "./nativeCall";
import { nativeCamera } from "./nativeCamera";
import { nativeScreen } from "./nativeScreen";
import { nativePtt } from "./ptt";
import { CAMERA_QUALITIES, Voice, audibleScreen, connectionRoute, roundTripMs, videoSource } from "./voice";
import type { Realtime } from "./realtime";

const share = vi.hoisted(() => ({
  stop: vi.fn(),
  track: { kind: "video" } as unknown as MediaStreamTrack,
  stream: { id: "screen" } as unknown as MediaStream,
  onError: (_message: string) => {},
}));
vi.mock("./screenTrack", () => ({
  screenTrack: vi.fn((_pull: unknown, _rate: number, onError: (message: string) => void) => {
    share.onError = onError;
    return { stream: share.stream, track: share.track, stop: share.stop };
  }),
}));

const systemAudio = vi.hoisted(() => ({
  stop: vi.fn(),
  track: { kind: "audio" } as unknown as MediaStreamTrack,
  fail: null as Error | null,
}));
vi.mock("./screenAudio", () => ({
  screenAudio: vi.fn(async () => {
    if (systemAudio.fail) throw systemAudio.fail;
    return { track: systemAudio.track, stop: systemAudio.stop };
  }),
  opusStereo: (sdp: string) => `${sdp}[stereo]`,
}));

const sounds = vi.hoisted(() => ({ playMicSound: vi.fn(), playScreenSound: vi.fn(), playLeaveSound: vi.fn(), playVoiceConnectSound: vi.fn() }));
vi.mock("./notifications", () => sounds);

const channel = { id: "voice-1", serverId: "server-1", name: "conversa", type: "voice" as const };
const participant = { peerId: "self", user: { id: "user-1", email: "amigo@example.com", name: "Amigo" }, muted: false, deafened: false, screen: false };

function setup() {
  let listener: (event: RealtimeEvent) => void = () => {};
  let notify = () => {};
  let status = "connected";
  let latency: (ms: number | null) => void = () => {};
  const send = vi.fn<(command: RealtimeCommand) => void>();
  const realtime = {
    getSnapshot: () => ({ status }),
    latency: 30,
    onLatency: (fn: typeof latency) => { latency = fn; return () => { latency = () => {}; }; },
    send,
    onEvent: (fn: typeof listener) => { listener = fn; return () => { listener = () => {}; }; },
    subscribe: (fn: () => void) => { notify = fn; return () => {}; },
  } as unknown as Realtime;
  const voice = new Voice(realtime);
  voice.start();
  return {
    voice, send, event: (event: RealtimeEvent) => listener(event), status: (next: string) => { status = next; notify(); },
    serverLatency: (ms: number | null) => latency(ms),
  };
}

function stream() {
  const track = { enabled: true, kind: "audio", stop: vi.fn(), onended: null };
  return { track, media: { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.spyOn(api, "voiceConfig").mockResolvedValue({ iceServers: [] });
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("AudioContext", class {
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
    createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    createAnalyser = () => ({ fftSize: 512, getFloatTimeDomainData: vi.fn(), disconnect: vi.fn() });
  });
});
afterEach(() => { vi.useRealTimers(); });

describe("voice moderation", () => {
  function microphone() {
    const media = stream();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(media.media),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    return media;
  }
  const moderator = { id: "user-9", email: "mod@example.com", name: "Bia" };

  it("keeps the microphone off while the moderation silences us", async () => {
    const media = microphone();
    const { voice, event, send } = setup();
    await voice.join(channel);
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [{ ...participant, muted: true, serverMuted: true }] });
    expect(media.track.enabled).toBe(false);
    expect(voice.getSnapshot()).toMatchObject({ serverMuted: true, muted: false });
    expect(voice.getSnapshot().notice).toMatch(/moderação silenciou/);
    send.mockClear();
    voice.toggleMute();
    expect(voice.getSnapshot().muted).toBe(false);
    expect(media.track.enabled).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(voice.getSnapshot().notice).toMatch(/não pode ligar o microfone/);

    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant] });
    expect(media.track.enabled).toBe(true);
    expect(voice.getSnapshot()).toMatchObject({ serverMuted: false, notice: "A moderação liberou o seu microfone." });
    vi.advanceTimersByTime(8_000);
    expect(voice.getSnapshot().notice).toBe("");
    voice.dispose();
  });

  it("joins the room it was moved to and says who disconnected it", async () => {
    microphone();
    const { voice, event, send } = setup();
    await voice.join(channel);
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [participant] });
    const stage = { ...channel, id: "voice-2", name: "palco" };
    event({ type: "voice.left", channelId: channel.id, reason: "moved", by: moderator, to: stage });
    expect(voice.getSnapshot().channel?.id).toBe("voice-2");
    expect(voice.getSnapshot().notice).toBe("Bia moveu você para palco.");
    await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith({ type: "voice.join", channelId: "voice-2", muted: false, deafened: false }));
    event({ type: "voice.joined", channelId: "voice-2", peerId: "self", participants: [participant] });
    expect(voice.getSnapshot().status).toBe("connected");

    sounds.playLeaveSound.mockClear();
    event({ type: "voice.left", channelId: "voice-2", reason: "disconnected", by: moderator });
    expect(voice.getSnapshot()).toMatchObject({ channel: null, status: "idle", notice: "Bia desconectou você da chamada." });
    expect(sounds.playLeaveSound).toHaveBeenCalledOnce();
    voice.dispose();
  });
});

describe("voice lifecycle", () => {
  it("discards late microphone permissions after leaving", async () => {
    const media = stream();
    let resolve!: (stream: MediaStream) => void;
    const capture = vi.fn(() => new Promise<MediaStream>(done => { resolve = done; }));
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: capture, enumerateDevices: vi.fn().mockResolvedValue([]),
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    const { voice, send } = setup();
    const joining = voice.join(channel);
    await vi.waitFor(() => expect(capture).toHaveBeenCalled());
    voice.leave();
    resolve(media.media);
    await joining;
    expect(media.track.stop).toHaveBeenCalledOnce();
    expect(send.mock.calls.some(([event]) => event.type === "voice.join")).toBe(false);
    expect(voice.getSnapshot().status).toBe("idle");
    voice.dispose();
  });

  it("releases tracks on disconnect and restores controls when reconnecting", async () => {
    const first = stream();
    const second = stream();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValueOnce(first.media).mockResolvedValueOnce(second.media),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    const { voice, event, status, send } = setup();
    await voice.join(channel);
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [participant] });
    expect(voice.getSnapshot().status).toBe("connected");
    voice.toggleDeafen();
    expect(first.track.enabled).toBe(false);
    expect(send).toHaveBeenLastCalledWith({ type: "voice.state", muted: true, deafened: true, screen: false, camera: false, screenAudio: false });
    status("reconnecting");
    expect(first.track.stop).toHaveBeenCalledOnce();
    expect(voice.getSnapshot().status).toBe("reconnecting");
    status("connected");
    event({ type: "ready", peerId: "new-self" });
    await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith({
      type: "voice.join", channelId: channel.id, muted: true, deafened: true,
    }));
    expect(second.track.enabled).toBe(false);
    voice.dispose();
    expect(second.track.stop).toHaveBeenCalledOnce();
  });

  it("plays the mic cue when muting or unmuting in a call, not before joining", async () => {
    const media = stream();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(media.media),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    sounds.playMicSound.mockClear();
    const { voice, event } = setup();
    voice.toggleMute();
    voice.toggleMute();
    expect(sounds.playMicSound).not.toHaveBeenCalled();
    await voice.join(channel);
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [participant] });
    voice.toggleMute();
    voice.toggleMute();
    expect(sounds.playMicSound).toHaveBeenCalledTimes(2);
    voice.toggleDeafen();
    expect(sounds.playMicSound).toHaveBeenCalledTimes(2);
    voice.dispose();
  });

  it("remembers mute and deafen across calls, instances and restarts", async () => {
    const first = setup();
    expect(first.voice.getSnapshot()).toMatchObject({ muted: false, deafened: false });
    first.voice.toggleMute();
    first.voice.toggleDeafen();
    expect(localStorage.getItem("noxxie.voice.muted")).toBe("on");
    expect(localStorage.getItem("noxxie.voice.deafened")).toBe("on");
    first.voice.dispose();

    // A new instance (app restarted, account or instance switched) starts as it was left.
    const media = stream();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(media.media),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    const { voice, send, event } = setup();
    expect(voice.getSnapshot()).toMatchObject({ muted: true, deafened: true });
    await voice.join(channel);
    // The mic is off before anyone could hear it, and the others see the icons from the start.
    expect(media.track.enabled).toBe(false);
    expect(send).toHaveBeenCalledWith({ type: "voice.join", channelId: channel.id, muted: true, deafened: true });
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [participant] });

    // Turning deafen off goes back to the mic as it was: still muted.
    voice.toggleDeafen();
    expect(localStorage.getItem("noxxie.voice.deafened")).toBe("off");
    expect(voice.getSnapshot()).toMatchObject({ muted: true, deafened: false });
    expect(media.track.enabled).toBe(false);
    voice.toggleMute();
    expect(localStorage.getItem("noxxie.voice.muted")).toBe("off");
    expect(media.track.enabled).toBe(true);
    voice.dispose();
    const next = setup();
    expect(next.voice.getSnapshot()).toMatchObject({ muted: false, deafened: false });
    next.voice.dispose();
  });

  it("ignores an unknown saved mute value", () => {
    localStorage.setItem("noxxie.voice.muted", "true");
    const { voice } = setup();
    expect(voice.getSnapshot().muted).toBe(false);
    voice.dispose();
  });

  it("plays the connect cue when the user joins, not when reconnecting or deafened", async () => {
    const media = stream();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(media.media),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    sounds.playVoiceConnectSound.mockClear();
    const { voice, event, status, send } = setup();
    await voice.join(channel);
    expect(sounds.playVoiceConnectSound).not.toHaveBeenCalled();
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [participant] });
    expect(sounds.playVoiceConnectSound).toHaveBeenCalledOnce();
    // The connection drops and the app joins again on its own: silent.
    status("reconnecting");
    status("connected");
    event({ type: "ready", peerId: "new-self" });
    await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "voice.join" })));
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [participant] });
    expect(sounds.playVoiceConnectSound).toHaveBeenCalledOnce();
    voice.hangUp();
    voice.toggleDeafen();
    await voice.join(channel);
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [participant] });
    expect(sounds.playVoiceConnectSound).toHaveBeenCalledOnce();
    voice.dispose();
  });

  it("plays the leave cue only when the user hangs up a call", async () => {
    const media = stream();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(media.media),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    sounds.playLeaveSound.mockClear();
    const { voice, event, send } = setup();
    voice.hangUp();
    expect(sounds.playLeaveSound).not.toHaveBeenCalled();
    await voice.join(channel);
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [participant] });
    // Replaced by another device: the app leaves on its own, silently.
    event({ type: "voice.left", channelId: channel.id, reason: "replaced" });
    expect(sounds.playLeaveSound).not.toHaveBeenCalled();
    await voice.join(channel);
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [participant] });
    voice.hangUp();
    expect(sounds.playLeaveSound).toHaveBeenCalledOnce();
    expect(send).toHaveBeenLastCalledWith({ type: "voice.leave" });
    expect(voice.getSnapshot()).toMatchObject({ status: "idle", channel: null });
    voice.dispose();
  });

  it("reports microphone permission errors without joining the server room", async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError")),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    const { voice, send } = setup();
    await voice.join(channel);
    expect(voice.getSnapshot().error).toMatch(/Permita o acesso/);
    expect(voice.getSnapshot().status).toBe("error");
    expect(send.mock.calls.some(([event]) => event.type === "voice.join")).toBe(false);
    voice.dispose();
  });

  it("elects one initial offerer and retains ICE candidates received before the offer", async () => {
    const media = stream();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(media.media),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    let peer!: FakePeer;
    class FakePeer {
      remoteDescription: RTCSessionDescriptionInit | null = null;
      localDescription = { toJSON: () => ({ type: "answer", sdp: "answer" }) };
      signalingState = "stable";
      connectionState = "new";
      onnegotiationneeded: (() => Promise<void>) | null = null;
      addTrack = vi.fn();
      close = vi.fn();
      addIceCandidate = vi.fn().mockResolvedValue(undefined);
      setLocalDescription = vi.fn().mockResolvedValue(undefined);
      setRemoteDescription = vi.fn(async (description: RTCSessionDescriptionInit) => { this.remoteDescription = description; });
      constructor() { peer = this; }
    }
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    const { voice, event, send } = setup();
    await voice.join(channel);
    event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [
      participant, { ...participant, peerId: "remote" },
    ] });
    await peer.onnegotiationneeded!();
    expect(peer.setLocalDescription).not.toHaveBeenCalled();
    event({ type: "voice.signal", channelId: channel.id, peerId: "remote", data: { candidate: { candidate: "candidate", usernameFragment: "ice" } } });
    event({ type: "voice.signal", channelId: channel.id, peerId: "remote", data: { description: { type: "offer", sdp: "a=ice-ufrag:ice\r\n" } } });
    await vi.waitFor(() => expect(peer.addIceCandidate).toHaveBeenCalledOnce());
    expect(send).toHaveBeenLastCalledWith({ type: "voice.signal", peerId: "remote", data: { description: { type: "answer", sdp: "answer" }, streams: {} } });
    voice.dispose();
    expect(peer.close).toHaveBeenCalledOnce();
  });
});

describe("screen sharing in a call", () => {
  const info = { source: "unknown" as const, width: 2560, height: 1440, maxWidth: 1920, maxHeight: 1080, frameRate: 30, cursor: true };

  class ScreenPeer {
    static all: ScreenPeer[] = [];
    remoteDescription = null;
    signalingState = "stable";
    connectionState = "new";
    ontrack: ((event: { track: { kind: string; onended?: () => void }; streams: MediaStream[] }) => void) | null = null;
    onconnectionstatechange: (() => void) | null = null;
    senders: { track: unknown; setParameters: ReturnType<typeof vi.fn>; replaceTrack: ReturnType<typeof vi.fn> }[] = [];
    addTrack = vi.fn((track: unknown) => {
      const sender = {
        track, getParameters: () => ({ encodings: [{}] }), setParameters: vi.fn().mockResolvedValue(undefined),
        replaceTrack: vi.fn(async (next: unknown) => { sender.track = next; }),
      };
      this.senders.push(sender);
      return sender;
    });
    removeTrack = vi.fn();
    getSenders = () => this.senders;
    close = vi.fn();
    constructor() { ScreenPeer.all.push(this); }
  }

  const screenSenders = (peer: ScreenPeer) => peer.addTrack.mock.calls.filter(([track]) => track === share.track);

  async function inCall(withAudio = false) {
    const media = stream();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(media.media),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    ScreenPeer.all = [];
    vi.stubGlobal("RTCPeerConnection", ScreenPeer);
    vi.stubGlobal("MediaStream", class { constructor(public tracks: unknown[]) {} });
    const stop = vi.spyOn(nativeScreen, "stop").mockResolvedValue(undefined);
    const start = vi.spyOn(nativeScreen, "start").mockResolvedValue(info);
    const call = setup();
    // Screen audio has its own tests below.
    call.voice.setShareAudio(withAudio);
    await call.voice.join(channel);
    call.event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [
      participant, { ...participant, peerId: "remote" },
    ] });
    sounds.playScreenSound.mockClear();
    return { ...call, start, stop };
  }

  it("plays the share cue when sharing starts and stops, not for the picker or leaving", async () => {
    const { voice, start } = await inCall();
    await voice.startScreen();
    expect(sounds.playScreenSound).toHaveBeenCalledTimes(1);
    voice.stopScreen();
    expect(sounds.playScreenSound).toHaveBeenCalledTimes(2);

    start.mockResolvedValueOnce(null);
    await voice.startScreen();
    let answer!: (value: typeof info) => void;
    start.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const starting = voice.startScreen();
    voice.stopScreen();
    answer(info);
    await starting;
    expect(sounds.playScreenSound).toHaveBeenCalledTimes(2);

    await voice.startScreen();
    expect(sounds.playScreenSound).toHaveBeenCalledTimes(3);
    voice.leave();
    expect(sounds.playScreenSound).toHaveBeenCalledTimes(3);
    voice.dispose();
  });

  it("sends the screen to every peer, including later ones, and stops it", async () => {
    const { voice, send, event, start, stop } = await inCall();
    await voice.startScreen();
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ maxWidth: 1920, maxHeight: 1080, frameRate: 30 }));
    expect(voice.getSnapshot()).toMatchObject({ screen: "live", screenInfo: info, localScreen: share.stream });
    expect(screenSenders(ScreenPeer.all[0])).toHaveLength(1);
    expect(send).toHaveBeenLastCalledWith({ type: "voice.state", muted: false, deafened: false, screen: true, camera: false, screenAudio: false });

    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [
      participant, { ...participant, peerId: "remote" }, { ...participant, peerId: "late" },
    ] });
    expect(ScreenPeer.all).toHaveLength(2);
    expect(screenSenders(ScreenPeer.all[1])).toHaveLength(1);

    voice.stopScreen();
    for (const peer of ScreenPeer.all) expect(peer.removeTrack).toHaveBeenCalledOnce();
    expect(share.stop).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(voice.getSnapshot()).toMatchObject({ screen: "idle", localScreen: null });
    expect(send).toHaveBeenLastCalledWith({ type: "voice.state", muted: false, deafened: false, screen: false, camera: false, screenAudio: false });
    voice.dispose();
  });

  it("stops receiving someone's screen by asking them to stop sending it, until it ends", async () => {
    const { voice, send, event } = await inCall();
    const sharing = { ...participant, peerId: "remote", screen: true };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, sharing] });
    voice.setScreenPaused("remote", true);
    expect(send).toHaveBeenLastCalledWith({ type: "voice.signal", peerId: "remote", data: { screenPaused: true } });
    expect(voice.getSnapshot().pausedScreens).toEqual({ remote: true });
    send.mockClear();
    voice.setScreenPaused("remote", true);
    expect(send).not.toHaveBeenCalled();

    // A reconnection on their side forgets it: said again once connected.
    const [peer] = ScreenPeer.all;
    peer.connectionState = "connected";
    peer.onconnectionstatechange?.();
    expect(send).toHaveBeenCalledWith({ type: "voice.signal", peerId: "remote", data: { screenPaused: true } });

    // The screen ended: the next one arrives as usual.
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, { ...sharing, screen: false }] });
    expect(send).toHaveBeenLastCalledWith({ type: "voice.signal", peerId: "remote", data: { screenPaused: false } });
    expect(voice.getSnapshot().pausedScreens).toEqual({});
    voice.dispose();
  });

  it("asks whoever shares to stop sending the audio we would not play, and stops playing it", async () => {
    const elements: HTMLAudioElement[] = [];
    const RealAudio = window.Audio;
    vi.stubGlobal("Audio", class extends RealAudio { constructor() { super(); elements.push(this); } });
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const { voice, send, event } = await inCall();
    const bia = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2", name: "Bia" }, screen: true, screenAudio: true };
    const caio = { ...participant, peerId: "caio", user: { ...participant.user, id: "user-3", name: "Caio" }, screen: true, screenAudio: true };
    const asked = (peerId: string) => send.mock.calls.map(([command]) => command)
      .filter(command => command.type === "voice.signal" && command.peerId === peerId && "screenAudioPaused" in command.data)
      .map(command => (command as { data: { screenAudioPaused: boolean } }).data.screenAudioPaused);
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, bia, caio] });
    // Bia's screen is in focus: only Caio is asked to stop sending his audio.
    expect(asked("remote")).toEqual([]);
    expect(asked("caio")).toEqual([true]);

    // Bia's screen audio arrives and plays.
    const peers = (voice as unknown as { peers: Map<string, { streams: Record<string, string> }> }).peers;
    peers.get("remote")!.streams = { "{screen}": "screen" };
    const biaPeer = ScreenPeer.all.find(peer => ScreenPeer.all.indexOf(peer) === [...peers.keys()].indexOf("remote"))!;
    biaPeer.ontrack!({ track: { kind: "audio" }, streams: [{ id: "{screen}" } as MediaStream] });
    const screenElement = elements.at(-1)!;
    expect(screenElement.muted).toBe(false);
    play.mockClear();

    // The focus moves to Caio: Bia stops sending and her element stops playing; Caio resumes.
    voice.focusScreen("caio");
    expect(asked("remote")).toEqual([true]);
    expect(asked("caio")).toEqual([true, false]);
    expect(screenElement.muted).toBe(true);
    expect(pause).toHaveBeenCalled();

    // Back to Bia: asked again, and her audio plays again.
    voice.focusScreen("remote");
    expect(asked("remote")).toEqual([true, false]);
    expect(asked("caio")).toEqual([true, false, true]);
    expect(screenElement.muted).toBe(false);
    expect(play).toHaveBeenCalled();

    // Silenced or deafened, nothing is worth sending either.
    voice.toggleScreenMute("user-2");
    expect(asked("remote")).toEqual([true, false, true]);
    voice.toggleScreenMute("user-2");
    voice.toggleDeafen();
    expect(asked("remote")).toEqual([true, false, true, false, true]);
    voice.toggleDeafen();
    expect(asked("remote").at(-1)).toBe(false);

    // A reconnection on their side forgets it: said again once connected.
    const caioPeer = ScreenPeer.all.find(peer => ScreenPeer.all.indexOf(peer) === [...peers.keys()].indexOf("caio"))!;
    caioPeer.connectionState = "connected";
    caioPeer.onconnectionstatechange?.();
    expect(asked("caio").at(-1)).toBe(true);
    voice.dispose();
  });

  it("reopens the microphone with new processing switches and sends it to every peer", async () => {
    const { voice, event } = await inCall();
    const bia = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2", name: "Bia" } };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, bia] });
    await vi.waitFor(() => expect(ScreenPeer.all.at(-1)?.senders.length).toBeGreaterThan(0));
    const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
    const previous = (await getUserMedia.mock.results[0].value as MediaStream).getAudioTracks()[0];
    const next = stream();
    getUserMedia.mockResolvedValueOnce(next.media);
    await voice.setProcessing({ echoCancellation: false });
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: { deviceId: undefined, noiseSuppression: true, echoCancellation: false, autoGainControl: true },
      video: false,
    });
    const mic = ScreenPeer.all.at(-1)!.senders[0];
    expect(mic.replaceTrack).toHaveBeenLastCalledWith(next.track);
    expect(previous.stop).toHaveBeenCalled();
    expect(next.track.stop).not.toHaveBeenCalled();
    expect(voice.getSnapshot().deviceBusy).toBe(false);
    voice.dispose();
  });

  it("stops sending our screen's audio, not its picture, to whoever does not play it", async () => {
    const { voice, event } = await inCall(true);
    const viewer = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2", name: "Bia" } };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, viewer] });
    await voice.startScreen();
    await vi.waitFor(() => expect(voice.getSnapshot().screenAudio).toBe(true));
    const peer = ScreenPeer.all.at(-1)!;
    const [screenSender, audioSender] = peer.senders.slice(-2);
    event({ type: "voice.signal", channelId: channel.id, peerId: "remote", data: { screenAudioPaused: true } });
    await vi.waitFor(() => expect(audioSender.replaceTrack).toHaveBeenLastCalledWith(null));
    expect(screenSender.replaceTrack).not.toHaveBeenCalledWith(null);
    event({ type: "voice.signal", channelId: channel.id, peerId: "remote", data: { screenAudioPaused: false } });
    await vi.waitFor(() => expect(audioSender.replaceTrack).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "audio" })));
    voice.dispose();
  });

  it("stops sending our screen to whoever stopped receiving it, and counts them", async () => {
    const { voice, event } = await inCall(true);
    await voice.startScreen();
    await vi.waitFor(() => expect(voice.getSnapshot().screenAudio).toBe(true));
    const [peer] = ScreenPeer.all;
    const video = peer.senders.find(sender => sender.track === share.track)!;
    const audio = peer.senders.find(sender => sender.track === systemAudio.track)!;

    event({ type: "voice.signal", channelId: channel.id, peerId: "remote", data: { screenPaused: true } });
    await vi.waitFor(() => expect(video.replaceTrack).toHaveBeenLastCalledWith(null));
    expect(audio.replaceTrack).toHaveBeenLastCalledWith(null);
    expect(peer.removeTrack).not.toHaveBeenCalled();
    expect(voice.getSnapshot().screenPausedBy).toEqual({ remote: true });

    event({ type: "voice.signal", channelId: channel.id, peerId: "remote", data: { screenPaused: false } });
    await vi.waitFor(() => expect(video.replaceTrack).toHaveBeenLastCalledWith(share.track));
    expect(audio.replaceTrack).toHaveBeenLastCalledWith(systemAudio.track);
    expect(voice.getSnapshot().screenPausedBy).toEqual({});
    voice.dispose();
  });

  it("shares at the chosen quality and frame rate, and remembers them", async () => {
    const { voice, start } = await inCall();
    await voice.startScreen({ quality: "720p", frameRate: 60, audio: false });
    expect(start).toHaveBeenLastCalledWith({ maxWidth: 1280, maxHeight: 720, frameRate: 60, cursor: true });
    const [peer] = ScreenPeer.all;
    await vi.waitFor(() => expect(peer.senders.find(sender => sender.track === share.track)!.setParameters)
      .toHaveBeenCalledWith({ encodings: [{ maxBitrate: 2_500_000 }] }));
    expect(voice.getSnapshot()).toMatchObject({ screenShare: { quality: "720p", frameRate: 60 }, screenQuality: "720p", screenFrameRate: 60, shareAudio: false });
    voice.stopScreen();
    expect(voice.getSnapshot().screenShare).toBeNull();

    // Without options: the saved ones.
    await voice.startScreen();
    expect(start).toHaveBeenLastCalledWith({ maxWidth: 1280, maxHeight: 720, frameRate: 60, cursor: true });
    voice.dispose();
    expect(setup().voice.getSnapshot()).toMatchObject({ screenQuality: "720p", screenFrameRate: 60, shareAudio: false });
  });

  it("sends who may draw right after sharing, again with each control update, and remembers the mode", async () => {
    const { voice, send, start } = await inCall();
    await voice.startScreen({ draw: { mode: "chosen", allowed: ["user-2"] }, overlay: false });
    const commands = send.mock.calls.map(([command]) => command.type);
    const shared = commands.lastIndexOf("voice.state");
    expect(send.mock.calls[shared][0]).toMatchObject({ screen: true });
    expect(send.mock.calls[shared + 1][0]).toEqual({ type: "screen.policy", mode: "chosen", allowed: ["user-2"] });
    expect(voice.getSnapshot()).toMatchObject({ drawPolicy: { mode: "chosen", allowed: ["user-2"] }, screenOverlay: false });

    // A reconnect starts the sharing over with anyone allowed: the controls bring the choice back.
    send.mockClear();
    voice.toggleMute();
    expect(send).toHaveBeenLastCalledWith({ type: "screen.policy", mode: "chosen", allowed: ["user-2"] });

    // Not sharing: nothing about drawing goes.
    voice.stopScreen();
    send.mockClear();
    voice.toggleMute();
    expect(send.mock.calls.some(([command]) => command.type === "screen.policy")).toBe(false);

    // The default sends nothing extra; the mode is saved, the people aren't.
    await voice.startScreen({ draw: { mode: "everyone", allowed: [] } });
    expect(start).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.some(([command]) => command.type === "screen.policy")).toBe(false);
    voice.stopScreen();
    await voice.startScreen({ draw: { mode: "onlyMe", allowed: [] } });
    voice.dispose();
    expect(setup().voice.getSnapshot()).toMatchObject({ drawPolicy: { mode: "onlyMe", allowed: [] }, screenOverlay: false });
  });

  it("defaults to 1080p at 30 fps", async () => {
    const { voice, start } = await inCall();
    await voice.startScreen();
    expect(start).toHaveBeenLastCalledWith({ maxWidth: 1920, maxHeight: 1080, frameRate: 30, cursor: true });
    await vi.waitFor(() => expect(ScreenPeer.all[0].senders.find(sender => sender.track === share.track)!.setParameters)
      .toHaveBeenCalledWith({ encodings: [{ maxBitrate: 2_500_000 }] }));
    voice.dispose();
  });

  it("returns to idle when the picker is dismissed", async () => {
    const { voice, start } = await inCall();
    start.mockResolvedValueOnce(null);
    await voice.startScreen();
    expect(voice.getSnapshot().screen).toBe("idle");
    expect(screenSenders(ScreenPeer.all[0])).toHaveLength(0);
    voice.dispose();
  });

  it("cancelling while picking closes the picker and ignores the late answer", async () => {
    const { voice, start, stop } = await inCall();
    let answer!: (value: typeof info) => void;
    start.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const starting = voice.startScreen();
    expect(voice.getSnapshot().screen).toBe("picking");
    voice.stopScreen();
    expect(stop).toHaveBeenCalledOnce();
    answer(info);
    await starting;
    expect(voice.getSnapshot().screen).toBe("idle");
    expect(screenSenders(ScreenPeer.all[0])).toHaveLength(0);
    voice.dispose();
  });

  it("ends sharing when leaving the call or when the capture ends", async () => {
    const { voice, stop } = await inCall();
    await voice.startScreen();
    share.onError("O compartilhamento de tela foi encerrado.");
    expect(voice.getSnapshot()).toMatchObject({ screen: "idle", error: "O compartilhamento de tela foi encerrado." });
    expect(stop).toHaveBeenCalledOnce();

    await voice.startScreen();
    voice.leave();
    expect(share.stop).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(voice.getSnapshot().screen).toBe("idle");
    voice.dispose();
  });

  it("the settings test taking the engine ends the call's sharing without stopping the capture", async () => {
    const { voice, stop } = await inCall();
    await voice.startScreen();
    const test = nativeScreen.claim(() => {});
    expect(voice.getSnapshot()).toMatchObject({ screen: "idle", error: expect.stringMatching(/teste/) });
    expect(stop).not.toHaveBeenCalled();
    test.release();
    voice.dispose();
  });

  it("shows screens received from peers until they leave", async () => {
    const { voice, event } = await inCall();
    const track: { kind: string; onended?: () => void } = { kind: "video" };
    ScreenPeer.all[0].ontrack!({ track, streams: [] });
    expect(Object.keys(voice.getSnapshot().remoteScreens)).toEqual(["remote"]);
    track.onended!();
    expect(voice.getSnapshot().remoteScreens).toEqual({});
    ScreenPeer.all[0].ontrack!({ track, streams: [] });
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant] });
    expect(voice.getSnapshot().remoteScreens).toEqual({});
    voice.dispose();
  });

  const audioSenders = (peer: ScreenPeer) => peer.addTrack.mock.calls.filter(([track]) => track === systemAudio.track);

  it("sends the computer's audio in the screen's stream to every peer, and stops it with the screen", async () => {
    systemAudio.fail = null;
    const { voice, send, event } = await inCall(true);
    await voice.startScreen();
    await vi.waitFor(() => expect(voice.getSnapshot().screenAudio).toBe(true));
    const [peer] = ScreenPeer.all;
    expect(peer.addTrack).toHaveBeenCalledWith(systemAudio.track, share.stream);
    expect(audioSenders(peer)).toHaveLength(1);
    await vi.waitFor(() => expect(peer.senders.at(-1)!.setParameters).toHaveBeenCalledWith({ encodings: [{ maxBitrate: 128_000 }] }));
    expect(send).toHaveBeenLastCalledWith({ type: "voice.state", muted: false, deafened: false, screen: true, camera: false, screenAudio: true });

    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [
      participant, { ...participant, peerId: "remote" }, { ...participant, peerId: "late" },
    ] });
    expect(audioSenders(ScreenPeer.all[1])).toHaveLength(1);

    voice.stopScreen();
    for (const each of ScreenPeer.all) expect(each.removeTrack).toHaveBeenCalledTimes(2);
    expect(systemAudio.stop).toHaveBeenCalledOnce();
    expect(voice.getSnapshot().screenAudio).toBe(false);
    expect(send).toHaveBeenLastCalledWith({ type: "voice.state", muted: false, deafened: false, screen: false, camera: false, screenAudio: false });
    voice.dispose();
  });

  it("shares only the screen when the option is off or the system cannot capture its audio", async () => {
    const off = await inCall(false);
    await off.voice.startScreen();
    expect(audioSenders(ScreenPeer.all[0])).toHaveLength(0);
    off.voice.dispose();

    systemAudio.fail = new Error("A captura do áudio do computador requer o Windows 10 21H2.");
    const { voice } = await inCall(true);
    await voice.startScreen();
    await vi.waitFor(() => expect(voice.getSnapshot().error).toMatch(/Windows 10 21H2/));
    expect(voice.getSnapshot()).toMatchObject({ screen: "live", screenAudio: false });
    expect(audioSenders(ScreenPeer.all[0])).toHaveLength(0);
    systemAudio.fail = null;
    voice.dispose();
  });

  it("remembers whether to include the computer's audio", () => {
    const first = setup();
    expect(first.voice.getSnapshot().shareAudio).toBe(true);
    first.voice.setShareAudio(false);
    first.voice.dispose();
    expect(setup().voice.getSnapshot().shareAudio).toBe(false);
  });

  it("plays a peer's screen audio apart from its voice, at our volume for that person", async () => {
    const elements: HTMLAudioElement[] = [];
    const RealAudio = window.Audio;
    vi.stubGlobal("Audio", class extends RealAudio { constructor() { super(); elements.push(this); } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const { voice, event } = await inCall();
    const remote = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2", name: "Bia" }, screen: true, screenAudio: true };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, remote] });
    const [voiceElement] = elements;
    // The peer names its screen's stream in signaling; its voice stream is unnamed.
    const peer = ScreenPeer.all.at(-1)!;
    const voiceTrack = { kind: "audio" };
    const screenTrackIn = { kind: "audio" };
    const voiceStream = { id: "{mic}" } as MediaStream;
    peer.ontrack!({ track: voiceTrack, streams: [voiceStream] });
    expect(voiceElement.srcObject).toBe(voiceStream);
    (voice as unknown as { peers: Map<string, { streams: Record<string, string> }> }).peers.get("remote")!.streams = { "{screen}": "screen" };
    peer.ontrack!({ track: screenTrackIn, streams: [{ id: "{screen}" } as MediaStream] });
    const screenElement = elements[1];
    expect(screenElement).toBeDefined();
    expect(voiceElement.srcObject).toBe(voiceStream);
    expect((screenElement.srcObject as unknown as { tracks: unknown[] }).tracks).toEqual([screenTrackIn]);
    expect(screenElement.volume).toBe(1);

    voice.setScreenVolume("user-2", 0.25);
    expect(screenElement.volume).toBe(0.25);
    expect(voiceElement.volume).toBe(1);
    voice.toggleScreenMute("user-2");
    expect(screenElement.muted).toBe(true);
    expect(voice.getSnapshot().screenVolumes["user-2"]).toEqual({ volume: 0.25, muted: true });
    // Moving the slider unmutes.
    voice.setScreenVolume("user-2", 0.5);
    expect(screenElement).toMatchObject({ muted: false, volume: 0.5 });
    voice.toggleDeafen();
    expect(screenElement.muted).toBe(true);
    voice.dispose();

    // Saved per person, for the next calls.
    expect(setup().voice.getSnapshot().screenVolumes["user-2"]).toEqual({ volume: 0.5, muted: false });
  });

  it("plays each voice at our volume, amplifies it above 100% and drops whoever is silenced", async () => {
    const elements: HTMLAudioElement[] = [];
    const RealAudio = window.Audio;
    vi.stubGlobal("Audio", class extends RealAudio { constructor() { super(); elements.push(this); } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const gains: { gain: { value: number } }[] = [];
    const boosted = { id: "boosted" } as MediaStream;
    const node = <T extends object>(extra: T) => ({ ...extra, connect: (next: unknown) => next, disconnect: vi.fn() });
    vi.stubGlobal("AudioContext", class {
      resume = vi.fn().mockResolvedValue(undefined);
      close = vi.fn().mockResolvedValue(undefined);
      createMediaStreamSource = () => node({});
      createAnalyser = () => ({ fftSize: 512, getFloatTimeDomainData: vi.fn(), disconnect: vi.fn() });
      createGain = () => { const gain = node({ gain: { value: 1 } }); gains.push(gain); return gain; };
      createMediaStreamDestination = () => ({ stream: boosted });
    });
    const { voice, event } = await inCall();
    const remote = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2", name: "Bia" } };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, remote] });
    const [voiceElement] = elements;
    const voiceStream = { id: "{mic}" } as MediaStream;
    ScreenPeer.all.at(-1)!.ontrack!({ track: { kind: "audio" }, streams: [voiceStream] });
    expect(voiceElement).toMatchObject({ volume: 1, muted: false });

    voice.setVoiceVolume("user-2", 0.5);
    expect(voiceElement.volume).toBe(0.5);
    // A media element stops at 100%: louder goes through a gain.
    voice.setVoiceVolume("user-2", 1.5);
    expect(voiceElement.srcObject).toBe(boosted);
    expect(voiceElement.volume).toBe(1);
    expect(gains[0].gain.value).toBe(1.5);
    voice.setVoiceVolume("user-2", 9);
    expect(gains[0].gain.value).toBe(2);
    voice.setVoiceVolume("user-2", 1);
    expect(voiceElement.srcObject).toBe(voiceStream);

    // Silenced for us only: nothing is sent to anyone.
    voice.toggleVoiceMute("user-2");
    expect(voiceElement.muted).toBe(true);
    expect(voice.getSnapshot().voiceVolumes["user-2"]).toEqual({ volume: 1, muted: true });
    voice.toggleVoiceMute("user-2");
    expect(voiceElement.muted).toBe(false);
    // Silenced by the moderation: dropped even if their app keeps sending.
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, { ...remote, muted: true, serverMuted: true }] });
    expect(voiceElement.muted).toBe(true);
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, remote] });
    expect(voiceElement.muted).toBe(false);
    // Apart from the screen's volume.
    expect(voice.getSnapshot().screenVolumes["user-2"]).toBeUndefined();
    voice.setVoiceVolume("user-2", 1.25);
    voice.dispose();

    expect(setup().voice.getSnapshot().voiceVolumes["user-2"]).toEqual({ volume: 1.25, muted: false });
  });

  it("plays each voice times the call's output volume, and remembers it", async () => {
    const elements: HTMLAudioElement[] = [];
    const RealAudio = window.Audio;
    vi.stubGlobal("Audio", class extends RealAudio { constructor() { super(); elements.push(this); } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const { voice, event } = await inCall();
    const remote = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2", name: "Bia" } };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, remote] });
    const [voiceElement] = elements;
    ScreenPeer.all.at(-1)!.ontrack!({ track: { kind: "audio" }, streams: [{ id: "{mic}" } as MediaStream] });
    voice.setVoiceVolume("user-2", 0.5);
    expect(voiceElement.volume).toBe(0.5);
    voice.setInputSettings({ outputVolume: 0.5 });
    expect(voiceElement.volume).toBe(0.25);
    voice.dispose();
    expect(setup().voice.getSnapshot().input.outputVolume).toBe(0.5);
  });

  it("binds push-to-talk in a call and transmits while the shortcut is held, globally or in the window", async () => {
    vi.spyOn(nativePtt, "available").mockReturnValue(true);
    let press: (pressed: boolean) => void = () => {};
    const bind = vi.spyOn(nativePtt, "bind").mockImplementation(async (_shortcut, onPress) => { press = onPress; return { trigger: "Ctrl+Shift+V", system: true }; });
    const unbind = vi.spyOn(nativePtt, "unbind").mockResolvedValue(undefined);
    const { voice } = await inCall();
    expect(bind).not.toHaveBeenCalled();

    voice.setInputSettings({ mode: "ptt", shortcut: "Control+Shift+KeyV" });
    expect(bind).toHaveBeenCalledWith("Control+Shift+KeyV", expect.any(Function));
    await vi.waitFor(() => expect(voice.getSnapshot().pttTrigger).toBe("Ctrl+Shift+V"));
    press(true);
    expect(voice.getSnapshot().talking).toBe(true);
    press(false);
    expect(voice.getSnapshot().talking).toBe(false);

    // Focused, the window's own keys work too; losing the focus releases.
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV", ctrlKey: true, shiftKey: true }));
    expect(voice.getSnapshot().talking).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyV" }));
    expect(voice.getSnapshot().talking).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV", ctrlKey: true, shiftKey: true }));
    window.dispatchEvent(new Event("blur"));
    expect(voice.getSnapshot().talking).toBe(false);

    voice.leave();
    expect(unbind).toHaveBeenCalledOnce();
    press(true);
    expect(voice.getSnapshot().talking).toBe(false);
    voice.dispose();
  });

  it("asks peers for stereo Opus in what they describe", async () => {
    const { event } = await inCall();
    const peer = ScreenPeer.all[0] as unknown as ScreenPeer & { setRemoteDescription: ReturnType<typeof vi.fn> };
    peer.setRemoteDescription = vi.fn().mockResolvedValue(undefined);
    (peer as unknown as { localDescription: unknown }).localDescription = { toJSON: () => ({ type: "answer", sdp: "answer" }) };
    (peer as unknown as { setLocalDescription: unknown }).setLocalDescription = vi.fn().mockResolvedValue(undefined);
    event({ type: "voice.signal", channelId: channel.id, peerId: "remote", data: { description: { type: "offer", sdp: "v=0\r\n" } } });
    await vi.waitFor(() => expect(peer.setRemoteDescription).toHaveBeenCalledWith({ type: "offer", sdp: "v=0\r\n[stereo]" }));
  });
});

describe("webcam in a call (webview)", () => {
  class CameraPeer {
    static all: CameraPeer[] = [];
    remoteDescription = null;
    localDescription = { toJSON: () => ({ type: "offer", sdp: "offer" }) };
    signalingState = "stable";
    connectionState = "new";
    onnegotiationneeded: (() => Promise<void>) | null = null;
    ontrack: ((event: { track: { kind: string; onended?: () => void }; streams: { id: string }[] }) => void) | null = null;
    senders: { track: unknown; setParameters: ReturnType<typeof vi.fn> }[] = [];
    addTrack = vi.fn((track: unknown) => {
      const sender = { track, getParameters: () => ({ encodings: [{}] }), setParameters: vi.fn().mockResolvedValue(undefined) };
      this.senders.push(sender);
      return sender;
    });
    removeTrack = vi.fn();
    close = vi.fn();
    setLocalDescription = vi.fn().mockResolvedValue(undefined);
    setRemoteDescription = vi.fn().mockResolvedValue(undefined);
    stats = new Map<string, unknown>();
    getStats = vi.fn(async () => this.stats);
    constructor() { CameraPeer.all.push(this); }
  }

  function camera(id = "cam-stream") {
    const track = { kind: "video", stop: vi.fn(), onended: null as null | (() => void), contentHint: "" };
    return { track, media: { id, getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] } as unknown as MediaStream };
  }

  async function inCall() {
    const mic = stream();
    const cams = [camera("cam-1"), camera("cam-2")];
    let next = 0;
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => constraints.video ? cams[next++].media : mic.media);
    const enumerate = vi.fn().mockResolvedValue([webcam("cam-1", "Webcam integrada")]);
    const addEventListener = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia, enumerateDevices: enumerate, addEventListener, removeEventListener: vi.fn(),
    } });
    /** Plugs or unplugs webcams, as the system tells the webview. */
    const plug = async (...devices: MediaDeviceInfo[]) => {
      enumerate.mockResolvedValue(devices);
      for (const [type, listener] of addEventListener.mock.calls) if (type === "devicechange") listener();
      await vi.advanceTimersByTimeAsync(0);
    };
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    CameraPeer.all = [];
    vi.stubGlobal("RTCPeerConnection", CameraPeer);
    vi.stubGlobal("MediaStream", class { id = "received"; constructor(public tracks: unknown[]) {} });
    const call = setup();
    await call.voice.join(channel);
    call.event({ type: "voice.joined", channelId: channel.id, peerId: "a-self", participants: [
      { ...participant, peerId: "a-self" }, { ...participant, peerId: "remote" },
    ] });
    await vi.waitFor(() => expect(call.voice.getSnapshot().cameraPresence).toBe("ready"));
    return { ...call, getUserMedia, cams, enumerate, plug };
  }

  const webcam = (deviceId: string, label: string) => ({ kind: "videoinput", deviceId, label, groupId: "", toJSON: () => ({}) }) as MediaDeviceInfo;

  const cameraSenders = (peer: CameraPeer, track: unknown) => peer.addTrack.mock.calls.filter(([sent]) => sent === track);

  it("sends the camera to every peer at the chosen quality, names its stream, and stops it", async () => {
    const { voice, send, event, getUserMedia, cams } = await inCall();
    await voice.startCamera();
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: false, video: expect.objectContaining({ width: { ideal: 640 }, height: { ideal: 360 } }) });
    expect(voice.getSnapshot()).toMatchObject({ camera: "live", localCamera: cams[0].media });
    expect(cameraSenders(CameraPeer.all[0], cams[0].track)).toHaveLength(1);
    await vi.waitFor(() => expect(CameraPeer.all[0].senders.at(-1)!.setParameters).toHaveBeenCalledWith({ encodings: [{ maxBitrate: 600_000 }] }));
    expect(send).toHaveBeenLastCalledWith({ type: "voice.state", muted: false, deafened: false, screen: false, camera: true, screenAudio: false });

    // The offer that adds the camera tells the peer which stream it is.
    await CameraPeer.all[0].onnegotiationneeded!();
    expect(send).toHaveBeenLastCalledWith({ type: "voice.signal", peerId: "remote", data: { description: { type: "offer", sdp: "offer" }, streams: { "cam-1": "camera" } } });

    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [
      { ...participant, peerId: "a-self" }, { ...participant, peerId: "remote" }, { ...participant, peerId: "late" },
    ] });
    expect(cameraSenders(CameraPeer.all[1], cams[0].track)).toHaveLength(1);

    voice.stopCamera();
    for (const peer of CameraPeer.all) expect(peer.removeTrack).toHaveBeenCalledOnce();
    expect(cams[0].track.stop).toHaveBeenCalledOnce();
    expect(voice.getSnapshot()).toMatchObject({ camera: "idle", localCamera: null });
    expect(send).toHaveBeenLastCalledWith({ type: "voice.state", muted: false, deafened: false, screen: false, camera: false, screenAudio: false });
    voice.dispose();
  });

  it("switching quality reopens the camera at the new size", async () => {
    const { voice, getUserMedia, cams } = await inCall();
    await voice.startCamera();
    voice.setCameraQuality("720p");
    await vi.waitFor(() => expect(voice.getSnapshot().localCamera).toBe(cams[1].media));
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: false, video: expect.objectContaining({ width: { ideal: 1280 }, height: { ideal: 720 } }) });
    expect(cams[0].track.stop).toHaveBeenCalledOnce();
    expect(localStorage.getItem("noxxie.voice.cameraQuality")).toBe("720p");
    voice.dispose();
  });

  it("turns the camera off with an error when the webcam is unplugged", async () => {
    const { voice, cams } = await inCall();
    await voice.startCamera();
    cams[0].track.onended!();
    expect(voice.getSnapshot()).toMatchObject({ camera: "idle", error: "", cameraError: expect.stringMatching(/desconectada/) });
    voice.dispose();
  });

  it("keeps camera errors off the call status and dims the button until a webcam is plugged in", async () => {
    const { voice, getUserMedia, enumerate, plug } = await inCall();
    enumerate.mockResolvedValue([]);
    getUserMedia.mockRejectedValueOnce(new DOMException("none", "NotFoundError"));
    await voice.startCamera();
    expect(voice.getSnapshot()).toMatchObject({ error: "", camera: "idle", cameraPresence: "none", cameraError: expect.stringMatching(/Nenhuma webcam/) });

    // Dimmed: a click looks again instead of failing once more.
    const calls = getUserMedia.mock.calls.length;
    await voice.startCamera();
    expect(getUserMedia).toHaveBeenCalledTimes(calls);

    await plug(webcam("cam-1", "Webcam integrada"));
    expect(voice.getSnapshot()).toMatchObject({ cameraPresence: "ready", cameraError: "" });
    voice.dispose();
  });

  it("names the chosen webcam once it's unplugged, and the arrow can pick another", async () => {
    const { voice, getUserMedia, plug } = await inCall();
    await plug(webcam("cam-1", "Webcam integrada"), webcam("cam-9", "Logitech C920"));
    voice.setCamera("cam-9");
    expect(localStorage.getItem("noxxie.voice.cameraLabel")).toBe("Logitech C920");

    await plug(webcam("cam-1", "Webcam integrada"));
    expect(voice.getSnapshot()).toMatchObject({ cameraPresence: "missing", cameraLabel: "Logitech C920", error: "" });
    const calls = getUserMedia.mock.calls.length;
    await voice.startCamera();
    expect(getUserMedia).toHaveBeenCalledTimes(calls);

    voice.setCamera("cam-1");
    expect(voice.getSnapshot().cameraPresence).toBe("ready");
    await voice.startCamera();
    expect(voice.getSnapshot().camera).toBe("live");
    voice.dispose();
  });

  it("files received videos as camera or screen by the stream names the peer sent", async () => {
    const { voice, event } = await inCall();
    event({ type: "voice.signal", channelId: channel.id, peerId: "remote", data: { description: { type: "answer", sdp: "x" }, streams: { "{cam}": "camera" } } });
    await vi.waitFor(() => expect(CameraPeer.all[0].setRemoteDescription).toHaveBeenCalled());
    CameraPeer.all[0].ontrack!({ track: { kind: "video" }, streams: [{ id: "{cam}" }] });
    expect(Object.keys(voice.getSnapshot().remoteCameras)).toEqual(["remote"]);
    expect(voice.getSnapshot().remoteScreens).toEqual({});
    CameraPeer.all[0].ontrack!({ track: { kind: "video" }, streams: [{ id: "{other}" }] });
    expect(Object.keys(voice.getSnapshot().remoteScreens)).toEqual(["remote"]);
    voice.dispose();
  });

  it("reads each peer's round trip every few seconds and forgets it when they leave", async () => {
    const { voice, event, serverLatency } = await inCall();
    expect(voice.getLatency().server).toBe(30);
    // A heartbeat redraws only what shows the round trip, never the whole app.
    const app = vi.fn(), tiles = vi.fn();
    const offApp = voice.subscribe(app), offTiles = voice.subscribeLatency(tiles);
    serverLatency(55);
    expect(voice.getLatency().server).toBe(55);
    expect(app).not.toHaveBeenCalled();
    expect(tiles).toHaveBeenCalledTimes(1);
    offApp(); offTiles();
    CameraPeer.all[0].stats = new Map([
      ["T1", { id: "T1", type: "transport", selectedCandidatePairId: "P2" }],
      ["P1", { id: "P1", type: "candidate-pair", currentRoundTripTime: 0.3 }],
      ["P2", { id: "P2", type: "candidate-pair", currentRoundTripTime: 0.0424 }],
    ]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(voice.getLatency().peers).toEqual({ remote: 42 });
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [{ ...participant, peerId: "a-self" }] });
    expect(voice.getLatency().peers).toEqual({});
    voice.dispose();
  });

  it("recognizes native peers' fixed stream IDs", () => {
    expect(videoSource("disc-call-camera", {})).toBe("camera");
    expect(videoSource("disc-call-screen", {})).toBe("screen");
    expect(videoSource("{abc}", { "{abc}": "camera" })).toBe("camera");
  });
});

describe("native calls (Linux: WebKitGTK has no WebRTC)", () => {
  function nativeEngine() {
    let emit: (event: CallEvent) => void = () => {};
    const spies = {
      supported: vi.spyOn(nativeCall, "supported").mockResolvedValue(true),
      join: vi.spyOn(nativeCall, "join").mockImplementation(async (_config, onEvent) => { emit = onEvent; return 7; }),
      leave: vi.spyOn(nativeCall, "leave").mockResolvedValue(undefined),
      peers: vi.spyOn(nativeCall, "peers").mockResolvedValue(undefined),
      signal: vi.spyOn(nativeCall, "signal").mockResolvedValue(undefined),
      mute: vi.spyOn(nativeCall, "mute").mockResolvedValue(undefined),
      deafen: vi.spyOn(nativeCall, "deafen").mockResolvedValue(undefined),
      devices: vi.spyOn(nativeCall, "devices").mockResolvedValue({
        inputs: [{ id: "alsa_input.usb", name: "Microfone USB", isDefault: true }],
        outputs: [{ id: "alsa_output.hdmi", name: "HDMI", isDefault: true }],
      }),
      startScreen: vi.spyOn(nativeCall, "startScreen").mockResolvedValue(undefined),
      stopScreen: vi.spyOn(nativeCall, "stopScreen").mockResolvedValue(undefined),
      startScreenAudio: vi.spyOn(nativeCall, "startScreenAudio").mockResolvedValue(undefined),
      stopScreenAudio: vi.spyOn(nativeCall, "stopScreenAudio").mockResolvedValue(undefined),
      setScreenVolume: vi.spyOn(nativeCall, "setScreenVolume").mockResolvedValue(undefined),
      setVoiceVolume: vi.spyOn(nativeCall, "setVoiceVolume").mockResolvedValue(undefined),
      setInputSettings: vi.spyOn(nativeCall, "setInputSettings").mockResolvedValue(undefined),
      setProcessing: vi.spyOn(nativeCall, "setProcessing").mockResolvedValue(undefined),
      setOutputVolume: vi.spyOn(nativeCall, "setOutputVolume").mockResolvedValue(undefined),
      pushToTalk: vi.spyOn(nativeCall, "pushToTalk").mockResolvedValue(undefined),
      meter: vi.spyOn(nativeCall, "meter").mockResolvedValue(undefined),
      frame: vi.spyOn(nativeCall, "frame").mockResolvedValue(new ArrayBuffer(0)),
      startCamera: vi.spyOn(nativeCall, "startCamera").mockResolvedValue(undefined),
      stopCamera: vi.spyOn(nativeCall, "stopCamera").mockResolvedValue(undefined),
    };
    return { ...spies, emit: (event: CallEvent) => emit(event) };
  }

  beforeEach(() => {
    // The webview has no peer connection (and must not be asked for a mic).
    vi.stubGlobal("RTCPeerConnection", undefined);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockRejectedValue(new Error("not used")),
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("starts the native call muted and deafened from the saved preference", async () => {
    localStorage.setItem("noxxie.voice.muted", "on");
    localStorage.setItem("noxxie.voice.deafened", "on");
    const engine = nativeEngine();
    const { voice, send } = setup();
    await voice.join(channel);
    expect(engine.join).toHaveBeenCalledWith(expect.objectContaining({ muted: true, deafened: true }), expect.any(Function));
    expect(send).toHaveBeenCalledWith({ type: "voice.join", channelId: channel.id, muted: true, deafened: true });
    voice.dispose();
  });

  async function inNativeCall() {
    const engine = nativeEngine();
    const call = setup();
    await call.voice.join(channel);
    call.event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [
      participant, { ...participant, peerId: "remote" },
    ] });
    return { ...call, engine };
  }

  it("joins through the engine and relays its signaling both ways", async () => {
    const { voice, send, event, engine } = await inNativeCall();
    expect(engine.join).toHaveBeenCalledWith(expect.objectContaining({ iceServers: [], inputId: "", muted: false, deafened: false }), expect.any(Function));
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith({ type: "voice.join", channelId: channel.id, muted: false, deafened: false });
    expect(engine.peers).toHaveBeenLastCalledWith("self", ["remote"]);
    expect(voice.getSnapshot().status).toBe("connecting");

    const offer = { description: { type: "offer" as const, sdp: "v=0\r\n" } };
    engine.emit({ type: "signal", peerId: "remote", data: offer });
    expect(send).toHaveBeenLastCalledWith({ type: "voice.signal", peerId: "remote", data: offer });
    const answer = { description: { type: "answer" as const, sdp: "v=0\r\n" } };
    event({ type: "voice.signal", channelId: channel.id, peerId: "remote", data: answer });
    expect(engine.signal).toHaveBeenCalledWith("remote", answer);

    engine.emit({ type: "peerState", peerId: "remote", state: "connected" });
    expect(voice.getSnapshot().status).toBe("connected");
    // Who speaks has listeners of its own: the app's state, and so the whole app, stays put.
    const changes = vi.fn(), speakers = vi.fn();
    const off = [voice.subscribe(changes), voice.subscribeSpeaking(speakers)];
    engine.emit({ type: "speaking", peerIds: ["remote", "self"] });
    expect(voice.getSpeaking()).toEqual(["remote", "self"]);
    expect(speakers).toHaveBeenCalledTimes(1);
    engine.emit({ type: "speaking", peerIds: ["remote", "self"] });
    expect(speakers).toHaveBeenCalledTimes(1);
    expect(changes).not.toHaveBeenCalled();
    off.forEach(unsubscribe => unsubscribe());

    voice.toggleMute();
    expect(engine.mute).toHaveBeenLastCalledWith(true);
    voice.leave();
    expect(engine.leave).toHaveBeenCalledWith(7);
    engine.emit({ type: "speaking", peerIds: ["remote"] });
    expect(voice.getSpeaking()).toEqual([]);
    voice.dispose();
  });

  it("sets each voice's volume in the engine, and keeps a silenced microphone off", async () => {
    const { voice, event, engine } = await inNativeCall();
    const remote = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2" } };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, remote] });
    expect(engine.setVoiceVolume).toHaveBeenLastCalledWith("remote", 1);
    voice.setVoiceVolume("user-2", 1.8);
    expect(engine.setVoiceVolume).toHaveBeenLastCalledWith("remote", 1.8);
    voice.toggleVoiceMute("user-2");
    expect(engine.setVoiceVolume).toHaveBeenLastCalledWith("remote", 0);
    voice.toggleVoiceMute("user-2");
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, { ...remote, serverMuted: true }] });
    expect(engine.setVoiceVolume).toHaveBeenLastCalledWith("remote", 0);

    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [{ ...participant, serverMuted: true }, remote] });
    expect(engine.mute).toHaveBeenLastCalledWith(true);
    voice.toggleMute();
    expect(engine.mute).toHaveBeenLastCalledWith(true);
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, remote] });
    expect(engine.mute).toHaveBeenLastCalledWith(false);
    voice.dispose();
  });

  it("lists the engine's devices and ends an abandoned join's call", async () => {
    const engine = nativeEngine();
    let finish!: (id: number) => void;
    engine.join.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { voice, send } = setup();
    await vi.waitFor(() => expect(voice.getSnapshot().devices.map(d => d.deviceId)).toEqual(["alsa_input.usb", "alsa_output.hdmi"]));
    expect(voice.getSnapshot().native).toBe(true);
    const joining = voice.join(channel);
    await vi.waitFor(() => expect(engine.join).toHaveBeenCalled());
    voice.leave();
    finish(9);
    await joining;
    expect(engine.leave).toHaveBeenCalledWith(9);
    expect(send.mock.calls.some(([command]) => command.type === "voice.join")).toBe(false);
    voice.dispose();
  });

  it("fails the call on engine errors", async () => {
    const { voice, engine } = await inNativeCall();
    engine.emit({ type: "error", message: "O microfone foi desconectado." });
    expect(voice.getSnapshot()).toMatchObject({ status: "error", error: "O microfone foi desconectado." });
    expect(engine.leave).toHaveBeenCalledWith(7);
    voice.dispose();
  });

  it("shares the screen through the engine and shows received screens as frames", async () => {
    const info = { source: "monitor" as const, width: 1920, height: 1080, maxWidth: 1920, maxHeight: 1080, frameRate: 30, cursor: true };
    vi.spyOn(nativeScreen, "start").mockResolvedValue(info);
    const stop = vi.spyOn(nativeScreen, "stop").mockResolvedValue(undefined);
    const { voice, send, event, engine } = await inNativeCall();
    await voice.startScreen({ quality: "1080p", frameRate: 60, audio: false });
    expect(engine.startScreen).toHaveBeenCalledWith(30, 4_000_000);
    expect(engine.startScreenAudio).not.toHaveBeenCalled();
    const local = voice.getSnapshot().localScreen as { pull: () => Promise<ArrayBuffer> };
    expect(local.pull).toBe(nativeScreen.frame);
    expect(send).toHaveBeenLastCalledWith({ type: "voice.state", muted: false, deafened: false, screen: true, camera: false, screenAudio: false });

    engine.emit({ type: "videoEnded", source: "screen", message: "O compartilhamento de tela foi encerrado." });
    expect(voice.getSnapshot()).toMatchObject({ screen: "idle", localScreen: null, error: "O compartilhamento de tela foi encerrado." });
    expect(engine.stopScreen).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();

    engine.emit({ type: "video", peerId: "remote", source: "screen", active: true });
    const remote = voice.getSnapshot().remoteScreens.remote as { pull: () => Promise<ArrayBuffer> };
    await remote.pull();
    expect(engine.frame).toHaveBeenLastCalledWith("remote", "screen");
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant] });
    expect(voice.getSnapshot().remoteScreens).toEqual({});
    expect(engine.peers).toHaveBeenLastCalledWith("self", []);
    voice.dispose();
  });
  it("sends the camera through the engine and shows received cameras as frames", async () => {
    const startForCall = vi.spyOn(nativeCamera, "startForCall").mockResolvedValue({ deviceId: "camera-2", width: 1280, height: 720, frameRate: 30, passthrough: true });
    const stopCamera = vi.spyOn(nativeCamera, "stop").mockResolvedValue(undefined);
    const { voice, send, event, engine } = await inNativeCall();
    voice.setCamera("camera-2");
    await voice.startCamera();
    expect(startForCall).toHaveBeenCalledWith("camera-2", 360);
    expect(engine.startCamera).toHaveBeenCalledWith(30, CAMERA_QUALITIES["360p"].bitrate);
    expect((voice.getSnapshot().localCamera as { pull: unknown }).pull).toBe(nativeCamera.frame);
    expect(send).toHaveBeenLastCalledWith({ type: "voice.state", muted: false, deafened: false, screen: false, camera: true, screenAudio: false });

    // A new quality restarts the camera; the others keep seeing it on.
    send.mockClear();
    voice.setCameraQuality("720p");
    await vi.waitFor(() => expect(startForCall).toHaveBeenLastCalledWith("camera-2", 720));
    await vi.waitFor(() => expect(voice.getSnapshot().camera).toBe("live"));
    expect(engine.startCamera).toHaveBeenLastCalledWith(30, CAMERA_QUALITIES["720p"].bitrate);
    expect(send.mock.calls.every(([command]) => command.type !== "voice.state" || command.camera)).toBe(true);

    engine.emit({ type: "videoEnded", source: "camera", message: "A webcam parou de enviar vídeo." });
    expect(voice.getSnapshot()).toMatchObject({ camera: "idle", localCamera: null, error: "", cameraError: "A webcam parou de enviar vídeo." });
    expect(stopCamera).toHaveBeenCalled();

    engine.emit({ type: "video", peerId: "remote", source: "camera", active: true });
    expect(voice.getSnapshot().remoteScreens).toEqual({});
    const remote = voice.getSnapshot().remoteCameras.remote as { pull: () => Promise<ArrayBuffer> };
    await remote.pull();
    expect(engine.frame).toHaveBeenLastCalledWith("remote", "camera");
    engine.emit({ type: "video", peerId: "remote", source: "camera", active: false });
    expect(voice.getSnapshot().remoteCameras).toEqual({});
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant] });
    voice.dispose();
  });

  it("sends the computer's audio with the engine's screen and sets each peer's screen volume", async () => {
    vi.spyOn(nativeScreen, "start").mockResolvedValue({ source: "monitor", width: 1920, height: 1080, maxWidth: 1920, maxHeight: 1080, frameRate: 30, cursor: true });
    vi.spyOn(nativeScreen, "stop").mockResolvedValue(undefined);
    const { voice, send, event, engine } = await inNativeCall();
    const bia = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2", name: "Bia" }, screen: true };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, bia] });
    expect(engine.setScreenVolume).toHaveBeenLastCalledWith("remote", 1);
    voice.setScreenVolume("user-2", 0.3);
    expect(engine.setScreenVolume).toHaveBeenLastCalledWith("remote", 0.3);
    voice.toggleScreenMute("user-2");
    expect(engine.setScreenVolume).toHaveBeenLastCalledWith("remote", 0);

    await voice.startScreen();
    await vi.waitFor(() => expect(voice.getSnapshot().screenAudio).toBe(true));
    expect(engine.startScreenAudio).toHaveBeenCalledOnce();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "voice.state", screen: true, screenAudio: true }));
    voice.stopScreen();
    expect(engine.stopScreen).toHaveBeenCalledOnce();
    expect(voice.getSnapshot().screenAudio).toBe(false);

    engine.startScreenAudio.mockRejectedValueOnce("Não foi possível capturar o áudio do computador: sem servidor.");
    await voice.startScreen();
    await vi.waitFor(() => expect(voice.getSnapshot().error).toMatch(/sem servidor/));
    expect(voice.getSnapshot()).toMatchObject({ screen: "live", screenAudio: false });
    voice.dispose();
  });

  it("plays only the screen in focus: the audio follows the focus, and each screen keeps its volume", async () => {
    const { voice, event, engine } = await inNativeCall();
    const bia = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2", name: "Bia" }, screen: true, screenAudio: true };
    const caio = { ...participant, peerId: "caio", user: { ...participant.user, id: "user-3", name: "Caio" }, screen: true, screenAudio: true };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, bia, caio] });
    const volumeOf = (peerId: string) => engine.setScreenVolume.mock.calls.filter(([id]) => id === peerId).at(-1)?.[1];
    // Nothing chosen: the first screen received is in focus.
    expect(volumeOf("remote")).toBe(1);
    expect(volumeOf("caio")).toBe(0);

    voice.focusScreen("caio");
    expect(volumeOf("remote")).toBe(0);
    expect(volumeOf("caio")).toBe(1);
    // Bia's volume, set while out of focus, applies once her screen is back in it.
    voice.setScreenVolume("user-2", 0.4);
    expect(volumeOf("remote")).toBe(0);
    voice.focusScreen("remote");
    expect(volumeOf("remote")).toBe(0.4);
    expect(volumeOf("caio")).toBe(0);

    // The screen in focus closes: the audio goes to the one that takes its place.
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, { ...bia, screen: false }, caio] });
    expect(volumeOf("remote")).toBe(0);
    expect(volumeOf("caio")).toBe(1);
    // Voices are not affected.
    expect(engine.setVoiceVolume).not.toHaveBeenCalledWith(expect.anything(), 0);
    voice.dispose();
  });

  it("gives the engine the processing switches at join and changes them during the call", async () => {
    localStorage.setItem("noxxie.voice.processing", JSON.stringify({ noiseSuppression: false }));
    const { voice, engine } = await inNativeCall();
    expect(engine.join).toHaveBeenCalledWith(expect.objectContaining({
      processing: { noiseSuppression: false, echoCancellation: true, autoGainControl: true },
    }), expect.any(Function));
    await voice.setProcessing({ autoGainControl: false });
    expect(engine.setProcessing).toHaveBeenLastCalledWith({ noiseSuppression: false, echoCancellation: true, autoGainControl: false });
    expect(JSON.parse(localStorage.getItem("noxxie.voice.processing")!)).toEqual({
      noiseSuppression: false, echoCancellation: true, autoGainControl: false,
    });
    // The engine processes the microphone itself: the webview never opens it.
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    voice.dispose();
  });

  it("gives the engine the input settings and volumes, at join and as they change", async () => {
    localStorage.setItem("noxxie.voice.inputSettings", JSON.stringify({ threshold: -35, inputVolume: 1.5, outputVolume: 0.8 }));
    const { voice, event, engine } = await inNativeCall();
    expect(engine.join).toHaveBeenCalledWith(expect.objectContaining({
      input: { gain: 1.5, pushToTalk: false, threshold: -35 }, outputVolume: 0.8,
    }), expect.any(Function));
    const bia = { ...participant, peerId: "remote", user: { ...participant.user, id: "user-2", name: "Bia" } };
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant, bia] });
    expect(engine.setVoiceVolume).toHaveBeenLastCalledWith("remote", 1);
    voice.setVoiceVolume("user-2", 0.4);
    expect(engine.setVoiceVolume).toHaveBeenLastCalledWith("remote", 0.4);

    voice.setInputSettings({ mode: "ptt", threshold: -20 });
    expect(engine.setInputSettings).toHaveBeenLastCalledWith({ gain: 1.5, pushToTalk: true, threshold: -20 });
    voice.setInputSettings({ outputVolume: 0.3 });
    expect(engine.setOutputVolume).toHaveBeenLastCalledWith(0.3);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "F8" }));
    expect(engine.pushToTalk).toHaveBeenLastCalledWith(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "F8" }));
    expect(engine.pushToTalk).toHaveBeenLastCalledWith(false);
    voice.dispose();
  });

  it("reports the engine's microphone level only while someone watches the meter", async () => {
    const { voice, engine } = await inNativeCall();
    const levels: number[] = [];
    const stop = voice.onInputLevel(db => levels.push(db));
    expect(engine.meter).toHaveBeenLastCalledWith(true);
    engine.emit({ type: "inputLevel", db: -24 });
    expect(levels).toEqual([-24]);
    stop();
    expect(engine.meter).toHaveBeenLastCalledWith(false);
    engine.emit({ type: "inputLevel", db: -12 });
    expect(levels).toEqual([-24]);
    voice.dispose();
  });

  it("shows the round trip the engine measures to each peer", async () => {
    const { voice, event, engine } = await inNativeCall();
    engine.emit({ type: "latency", peerId: "remote", ms: 87 });
    expect(voice.getLatency().peers).toEqual({ remote: 87 });
    engine.emit({ type: "latency", peerId: "stranger", ms: 5 });
    expect(voice.getLatency().peers).toEqual({ remote: 87 });
    engine.emit({ type: "latency", peerId: "remote", ms: null });
    expect(voice.getLatency().peers).toEqual({});
    engine.emit({ type: "latency", peerId: "remote", ms: 90 });
    event({ type: "voice.participants", serverId: "server-1", channelId: channel.id, participants: [participant] });
    expect(voice.getLatency().peers).toEqual({});
    voice.dispose();
  });

  it("dims the camera when the engine finds none, then brings it back when one shows up", async () => {
    vi.spyOn(nativeCamera, "startForCall").mockRejectedValue("A câmera selecionada não está disponível. Atualize os dispositivos.");
    const devices = vi.spyOn(nativeCamera, "devices").mockResolvedValue([]);
    const { voice } = await inNativeCall();
    await voice.startCamera();
    await vi.waitFor(() => expect(voice.getSnapshot().cameraPresence).toBe("none"));
    expect(voice.getSnapshot()).toMatchObject({ error: "", camera: "idle" });

    devices.mockResolvedValue([{ id: "camera-1", name: "Webcam" }]);
    await voice.refreshCameras();
    expect(voice.getSnapshot()).toMatchObject({ cameraPresence: "ready", cameraError: "" });
    voice.dispose();
  });

  it("keeps a failure that isn't about a missing webcam on the camera button", async () => {
    vi.spyOn(nativeCamera, "startForCall").mockRejectedValue("Acesso à câmera negado.");
    vi.spyOn(nativeCamera, "devices").mockResolvedValue([{ id: "camera-1", name: "Webcam" }]);
    const { voice } = await inNativeCall();
    await voice.startCamera();
    await vi.waitFor(() => expect(voice.getSnapshot().cameraPresence).toBe("ready"));
    expect(voice.getSnapshot()).toMatchObject({ error: "", cameraError: "Acesso à câmera negado." });
    voice.dispose();
  });

  it("the settings test taking the camera turns the call's camera off without stopping the test", async () => {
    vi.spyOn(nativeCamera, "startForCall").mockResolvedValue({ deviceId: "camera-1", width: 640, height: 360, frameRate: 30, passthrough: true });
    const stopCamera = vi.spyOn(nativeCamera, "stop").mockResolvedValue(undefined);
    const { voice, send, engine } = await inNativeCall();
    await voice.startCamera();
    const test = nativeCamera.claim(() => {});
    expect(voice.getSnapshot()).toMatchObject({ camera: "idle", error: "", cameraError: expect.stringMatching(/teste de câmera/) });
    expect(engine.stopCamera).toHaveBeenCalledOnce();
    expect(stopCamera).not.toHaveBeenCalled();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "voice.state", camera: false }));
    test.release();
    voice.dispose();
  });
});

describe("audibleScreen", () => {
  const sharer = (peerId: string) => ({ ...participant, peerId, user: { ...participant.user, id: peerId }, screen: true });
  const base = { peerId: "self", focusedScreen: null, pausedScreens: {}, localScreen: null, participants: [{ ...participant, peerId: "self" }, sharer("bia"), sharer("caio")] };

  it("is the screen in focus, else the first one we still receive", () => {
    expect(audibleScreen(base)).toBe("bia");
    expect(audibleScreen({ ...base, focusedScreen: "caio" })).toBe("caio");
    expect(audibleScreen({ ...base, pausedScreens: { bia: true } })).toBe("caio");
    // A screen chosen that is gone gives way to the next one.
    expect(audibleScreen({ ...base, focusedScreen: "gone" })).toBe("bia");
    expect(audibleScreen({ ...base, participants: [base.participants[0]] })).toBeNull();
  });

  it("never is our own share, not even from another device of our account", () => {
    const otherDevice = { ...sharer("other-device"), user: base.participants[0].user };
    expect(audibleScreen({ ...base, participants: [base.participants[0], otherDevice], focusedScreen: "other-device" })).toBeNull();
  });

  it("is no one while our own screen is in focus", () => {
    const self = { ...base, participants: [{ ...base.participants[0], screen: true }, sharer("bia")], localScreen: {} as MediaStream, focusedScreen: "self" };
    expect(audibleScreen(self)).toBeNull();
    // Without our share, the focus on it falls back to the others'.
    expect(audibleScreen({ ...self, localScreen: null })).toBe("bia");
  });
});

describe("round trip from WebRTC stats", () => {
  const report = (...entries: Record<string, unknown>[]) => new Map(entries.map(entry => [String(entry.id), entry])) as unknown as RTCStatsReport;

  it("prefers the selected ICE pair, then a nominated one, then RTCP", () => {
    expect(roundTripMs(report(
      { id: "T", type: "transport", selectedCandidatePairId: "B" },
      { id: "A", type: "candidate-pair", currentRoundTripTime: 0.5, nominated: true, state: "succeeded" },
      { id: "B", type: "candidate-pair", currentRoundTripTime: 0.012 },
    ))).toBe(12);
    expect(roundTripMs(report(
      { id: "A", type: "candidate-pair", currentRoundTripTime: 0.5, nominated: false, state: "succeeded" },
      { id: "B", type: "candidate-pair", currentRoundTripTime: 0.08, nominated: true, state: "succeeded" },
    ))).toBe(80);
    expect(roundTripMs(report(
      { id: "R1", type: "remote-inbound-rtp", roundTripTime: 0.2 },
      { id: "R2", type: "remote-inbound-rtp", roundTripTime: 0.15 },
    ))).toBe(150);
    expect(roundTripMs(report({ id: "A", type: "candidate-pair", nominated: true, state: "succeeded" }))).toBeNull();
  });

  it("describes the route of the selected ICE pair", () => {
    const pair = (local: Record<string, unknown>, remote: Record<string, unknown>) => report(
      { id: "T", type: "transport", selectedCandidatePairId: "P" },
      { id: "P", type: "candidate-pair", localCandidateId: "L", remoteCandidateId: "R" },
      { id: "L", type: "local-candidate", ...local },
      { id: "R", type: "remote-candidate", ...remote },
    );
    expect(connectionRoute(pair({ address: "2804:14c::1", candidateType: "host" }, { address: "2804:7f0::9", candidateType: "srflx" })))
      .toEqual({ family: "ipv6", relay: false });
    expect(connectionRoute(pair({ address: "203.0.113.7", candidateType: "srflx" }, { address: "198.51.100.2", candidateType: "relay" })))
      .toEqual({ family: "ipv4", relay: true });
    // A peer behind an mDNS name, and an old browser with `ip` only.
    expect(connectionRoute(pair({ ip: "192.168.0.5", candidateType: "host" }, { address: "f1c2.local", candidateType: "host" })))
      .toEqual({ family: "ipv4", relay: false });
    expect(connectionRoute(report({ id: "T", type: "transport" }))).toBeNull();
  });
});

describe("screen sharing in the browser", () => {
  class BrowserPeer {
    static all: BrowserPeer[] = [];
    remoteDescription = null;
    signalingState = "stable";
    connectionState = "new";
    addTrack = vi.fn((track: unknown) => ({
      track, getParameters: () => ({ encodings: [{}] }), setParameters: vi.fn().mockResolvedValue(undefined),
      replaceTrack: vi.fn().mockResolvedValue(undefined),
    }));
    removeTrack = vi.fn();
    getSenders = () => [];
    close = vi.fn();
    constructor() { BrowserPeer.all.push(this); }
  }

  function display(withAudio: boolean) {
    const video = { kind: "video", contentHint: "", stop: vi.fn(), onended: null as (() => void) | null,
      getSettings: () => ({ width: 1920, height: 1080, frameRate: 30, displaySurface: "monitor" }) };
    const audio = { kind: "audio", contentHint: "", stop: vi.fn() };
    const tracks = withAudio ? [video, audio] : [video];
    const media = { id: "display", getTracks: () => tracks, getVideoTracks: () => [video], getAudioTracks: () => (withAudio ? [audio] : []) };
    return { video, audio, media: media as unknown as MediaStream };
  }

  async function inBrowserCall(getDisplayMedia: ReturnType<typeof vi.fn>) {
    const mic = stream();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(mic.media), getDisplayMedia,
      enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    BrowserPeer.all = [];
    vi.stubGlobal("RTCPeerConnection", BrowserPeer);
    const native = vi.spyOn(nativeScreen, "start");
    const call = setup();
    await call.voice.join(channel);
    call.event({ type: "voice.joined", channelId: channel.id, peerId: "self", participants: [
      participant, { ...participant, peerId: "remote" },
    ] });
    return { ...call, native };
  }

  it("offers sharing and sends the browser's capture, with its audio, to the peers", async () => {
    const captured = display(true);
    const getDisplayMedia = vi.fn().mockResolvedValue(captured.media);
    const { voice, send, native } = await inBrowserCall(getDisplayMedia);
    expect(voice.getSnapshot().screenSupported).toBe(true);
    await voice.startScreen({ quality: "720p", frameRate: 60, audio: true });
    expect(native).not.toHaveBeenCalled();
    expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({
      video: expect.objectContaining({ width: { max: 1280 }, height: { max: 720 } }), systemAudio: "include",
    }));
    expect(voice.getSnapshot()).toMatchObject({ screen: "live", screenAudio: true, localScreen: captured.media, error: "" });
    expect(voice.getSnapshot().screenInfo).toMatchObject({ source: "monitor", width: 1920, height: 1080 });
    const sent = BrowserPeer.all[0].addTrack.mock.calls.map(([track]) => track);
    expect(sent).toEqual(expect.arrayContaining([captured.video, captured.audio]));
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "voice.state", screen: true, screenAudio: true }));

    voice.stopScreen();
    expect(captured.video.stop).toHaveBeenCalled();
    expect(captured.audio.stop).toHaveBeenCalled();
    expect(voice.getSnapshot()).toMatchObject({ screen: "idle", localScreen: null, screenAudio: false });
    voice.dispose();
  });

  it("stops when the browser ends the capture, and says when no audio came", async () => {
    const captured = display(false);
    const { voice } = await inBrowserCall(vi.fn().mockResolvedValue(captured.media));
    await voice.startScreen({ audio: true });
    expect(voice.getSnapshot()).toMatchObject({ screen: "live", screenAudio: false });
    expect(voice.getSnapshot().error).toMatch(/Compartilhar áudio/);
    captured.video.onended!();
    expect(voice.getSnapshot().screen).toBe("idle");
    voice.dispose();
  });

  it("goes back to idle when the picker is closed, and drops a capture that arrives after cancelling", async () => {
    const getDisplayMedia = vi.fn().mockRejectedValueOnce(new DOMException("Permission denied", "NotAllowedError"));
    const { voice } = await inBrowserCall(getDisplayMedia);
    await voice.startScreen();
    expect(voice.getSnapshot()).toMatchObject({ screen: "idle", error: "" });

    const captured = display(false);
    let answer!: (media: MediaStream) => void;
    getDisplayMedia.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const starting = voice.startScreen();
    expect(voice.getSnapshot().screen).toBe("picking");
    voice.stopScreen();
    answer(captured.media);
    await starting;
    expect(captured.video.stop).toHaveBeenCalled();
    expect(voice.getSnapshot().screen).toBe("idle");
    voice.dispose();
  });
});
