import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import {
  ArrowRightLeft, ExternalLink, Eye, EyeOff, Headphones, LayoutGrid, LoaderCircle, Maximize, MessageSquareText, Mic, MicOff, Minimize, MonitorUp, PhoneOff, Pin, PinOff, ShieldOff,
  Signal, SignalHigh, SignalLow, SignalMedium, SignalZero, Users, Video, Volume2, VolumeOff, VolumeX, type LucideIcon,
} from "lucide-react";
import type { Channel, DrawColor, DrawTool, User, VoiceParticipant } from "@noxxie/shared";
import { DEFAULT_POLICY, mayDraw } from "@/lib/annotations";
import { desktopDrawing } from "@/lib/desktopOverlay";
import { roomChatWindow, useRoomChatWindow } from "@/lib/roomChatWindow";
import { api, message } from "@/lib/api";
import type { Realtime } from "@/lib/realtime";
import {
  DEFAULT_SCREEN_VOLUME, DEFAULT_VOICE_VOLUME, effectiveVolume, MAX_VOICE_VOLUME, screenLabel, type ScreenFeed, type ScreenVolume, type VideoFeed, type Voice, type VoiceState,
  type SpeakingSource, type ConnectionRoute,
} from "@/lib/voice";
import { useSpeaking } from "@/hooks/useVoice";
import { isCompact, useCompact } from "@/hooks/useCompact";
import { NativeFramePreview } from "@/features/voice/NativeFramePreview";
import { AnnotationLayer, DrawPermissions, DrawToolbar, PointersBadge, ToolButton, useAnnotations, type AnnotationTool } from "@/features/voice/ScreenAnnotations";
import { ProfileButton, useUserMenu } from "@/features/profile/ProfileCard";
import { canModerateVoice, useServerRoles } from "@/features/servers/ServerRoles";
import { SEPARATOR, type MenuEntry } from "@/shared/ContextMenu";
import { TextChannel } from "@/features/chat/TextChannel";
import { Avatar, LiveTag } from "@/shared/ui";
import { GlideSelect } from "@/shared/GlideSelect";
import { FloatingPanel, usePanelWidth } from "@/shared/FloatingPanel";
import { formatTime, useT } from "@/i18n";
import { common } from "@/locales/common";
import { voice as messages } from "@/locales/voice";
import styles from "./VoiceChannel.module.css";
import { useSpringReorder, type SpringReorderItem } from "./springReorder";

export const voiceStatusKeys = {
  idle: "statusIdle", connecting: "statusConnecting", connected: "statusConnected",
  reconnecting: "statusReconnecting", error: "statusError",
} as const satisfies Record<VoiceState["status"], string>;

/**
 * Status pill above the app bar. A healthy call is already shown by the bar's call
 * controls, so this only appears while connecting, on errors or when autoplay is blocked.
 * With the call's screen open (`viewing`), that screen shows the progress instead.
 */
export function CallStatus({ voice, state, serverName, viewing = false, onOpen }: {
  voice: Voice; state: VoiceState; serverName?: string; viewing?: boolean; onOpen: () => void;
}) {
  const t = useT(messages);
  const tc = useT(common);
  // Being moved, disconnected or silenced by the moderation.
  const notice = state.notice ? <p className={styles.callStatus} role="status">{state.notice}</p> : null;
  if (!state.channel) return state.error ? <p className={`${styles.callStatus} error`} role="status">{state.error}</p> : notice;
  const healthy = state.status === "connected" || (viewing && state.status !== "error");
  if (healthy && !state.playbackBlocked && !state.error) return notice;
  return <section className={`${styles.callStatus} ${state.status === "error" ? "error" : ""}`} aria-label={t("currentCall")}>
    <span className={`status-dot ${state.status === "connected" ? "ok" : ""}`} />
    <div className={styles.callStatusBody}>
      <button className={styles.callStatusMain} onClick={onOpen}><strong role="status">{t(voiceStatusKeys[state.status])}</strong><span>{state.channel.name}{serverName ? ` · ${serverName}` : ""}</span></button>
      {state.error && <span className={styles.callStatusError} role="alert">{state.error}</span>}
    </div>
    {state.status === "error" && <button className="button secondary small" onClick={() => void voice.join(state.channel!)}>{tc("retry")}</button>}
    {state.playbackBlocked && <button className="button secondary small" onClick={() => void voice.resumePlayback()}>{t("enablePlayback")}</button>}
  </section>;
}

/** A video ends with its sharing; draw errors only mean a frame was skipped. */
const ignoreFrameError = () => {};

export function StreamVideo({ stream, label, mirrored = false, fullscreen = true }: {
  stream: MediaStream; label: string; mirrored?: boolean;
  /** Double-click puts the video itself in full screen (screens handle it on their frame). */
  fullscreen?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.srcObject = stream;
    void video.play?.()?.catch(() => {});
    return () => { video.srcObject = null; };
  }, [stream]);
  return <video ref={ref} className={mirrored ? "mirrored" : undefined} autoPlay muted playsInline aria-label={label}
    onDoubleClick={fullscreen ? () => void ref.current?.requestFullscreen?.().catch(() => {}) : undefined} />;
}

/** Whether `element` is in full screen now, following the browser's changes (Esc included). */
function useFullscreen(element: RefObject<HTMLElement | null>) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => setOn(!!element.current && document.fullscreenElement === element.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [element]);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    else void element.current?.requestFullscreen?.().catch(() => {});
  };
  return [on, toggle] as const;
}

/**
 * A webcam's picture: a media stream (webview) or JPEG frames from a native engine.
 * In the spotlight, a double click on it goes full screen.
 */
function CameraFrames({ feed, label, mirrored }: { feed: VideoFeed; label: string; mirrored: boolean }) {
  return "pull" in feed
    ? <NativeFramePreview active pull={feed.pull} label={label} mirrored={mirrored} onError={ignoreFrameError} />
    : <StreamVideo stream={feed} label={label} mirrored={mirrored} fullscreen={false} />;
}

/** A webcam filling its tile. */
export function CameraVideo({ feed, label, mirrored }: { feed: VideoFeed; label: string; mirrored: boolean }) {
  return <div className={styles.tileVideo}><CameraFrames feed={feed} label={label} mirrored={mirrored} /></div>;
}

/** Whether `participant`'s camera is on in the call we are in (ours: while sending). */
function cameraOn(participant: VoiceParticipant, state: VoiceState, active: boolean) {
  if (!active) return false;
  return state.peerId && participant.peerId === state.peerId ? state.camera === "live" : !!participant.camera;
}

/**
 * Someone in the spotlight, chosen by us with a click on the tile: their
 * camera (or, with it off, their avatar) fills the stage and everyone else
 * (screens included) goes to the strip below. A double click on the camera
 * puts it in full screen, as with a screen; the button goes back to the grid
 * (or to the shared screen).
 */
function SpotlightStage({ participant, self, camera, feed, speakers, sharing, strip, onExit, end, start }: {
  participant: VoiceParticipant; self: boolean;
  /** Who speaks in our call. */
  speakers: SpeakingSource;
  /** The camera is on (for us: sending); `feed` is its picture, once it arrives. */
  camera: boolean; feed: VideoFeed | null | undefined;
  /** A screen is shared in the call: going back shows it again. */
  sharing: boolean;
  strip: ReactNode;
  onExit: () => void;
  end?: ReactNode;
  start?: ReactNode;
}) {
  const t = useT(messages);
  const speaking = useSpeaking(speakers, participant.peerId);
  const stage = useRef<HTMLElement>(null);
  const [fullscreen, toggleFullscreen] = useFullscreen(stage);
  const name = participant.user.name;
  const video = camera && feed;
  const label = camera ? (self ? t("yourCamera") : t("cameraOf", { name })) : self ? `${name} ${t("youSuffix")}` : name;
  return <>
    <header className={styles.stageHeader}>
      {start}
      <h1>{label}</h1>
      <span className={styles.callHeaderEnd}>
        <button type="button" className={styles.pill} onClick={onExit}>
          {sharing ? <MonitorUp size={16} aria-hidden /> : <LayoutGrid size={16} aria-hidden />}{sharing ? t("backToScreen") : t("backToGrid")}
        </button>
        {video && <button type="button" className={`${styles.pill} ${styles.pillIcon}`} aria-pressed={fullscreen}
          aria-label={fullscreen ? t("exitFullscreen") : t("fullscreen")} title={fullscreen ? t("exitFullscreenEsc") : t("fullscreen")} onClick={toggleFullscreen}>
          {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>}
        {end}
      </span>
    </header>

    <section ref={stage} className={`${styles.stage} ${speaking ? "is-speaking" : ""}`} aria-label={label}>
      {video
        ? <div className={styles.stageFrames} onDoubleClick={toggleFullscreen}>
          <CameraFrames feed={video} label={label} mirrored={self} />
        </div>
        : <div className={styles.stageAvatar}>
          <Avatar name={name} src={participant.user.avatar} still={participant.user.avatarStill} size="xl" />
          {camera && <p className={styles.stageNote} role="status">{t("loadingCamera")}</p>}
        </div>}
    </section>

    <ul className={styles.strip} aria-label={sharing ? t("otherScreens") : t("otherParticipants")}>{strip}</ul>
  </>;
}

/**
 * Our own volume for the audio of someone's screen: it changes nothing for
 * the others, nor that person's voice.
 */
function ScreenVolumeControl({ name, setting, onVolume, onMute }: {
  name: string; setting: ScreenVolume; onVolume: (volume: number) => void; onMute: () => void;
}) {
  const t = useT(messages);
  const silent = effectiveVolume(setting) === 0;
  const percent = Math.round(setting.volume * 100);
  return <span className={styles.screenVolume}>
    <button className="icon-button on-dark small" aria-pressed={setting.muted}
      aria-label={setting.muted ? t("unmuteScreenAudioOf", { name }) : t("muteScreenAudioOf", { name })}
      title={setting.muted ? t("unmuteScreenAudio") : t("muteScreenAudio")} onClick={onMute}>
      {silent ? <VolumeX size={15} /> : <Volume2 size={15} />}
    </button>
    <input type="range" min={0} max={100} step={1} value={setting.muted ? 0 : percent}
      aria-label={t("screenVolumeOf", { name })} aria-valuetext={setting.muted ? t("silenced") : `${percent}%`}
      title={setting.muted ? t("silenced") : `${percent}%`}
      onChange={event => onVolume(Number(event.currentTarget.value) / 100)} />
  </span>;
}

/** Eye icon of "stop receiving": crossed out while the screen comes in. */
function ReceiveIcon({ receiving, size }: { receiving: boolean; size: number }) {
  return receiving ? <EyeOff size={size} aria-hidden /> : <Eye size={size} aria-hidden />;
}

/** A screen of the call: ours, or one received from `peerId`. */
export interface Share {
  peerId: string;
  /** Who shares it (absent for ours while the participant list catches up). */
  participant?: VoiceParticipant;
  mine: boolean;
  /** The picture; absent while it starts arriving. */
  feed?: ScreenFeed;
  /** We stopped receiving it; for ours, we do not show it (it starts so). */
  paused: boolean;
}

/** Every screen in the call, the ones received first (in the participant order), ours last. */
export function callShares(state: VoiceState, participants: VoiceParticipant[]): Share[] {
  const remote: Share[] = participants.filter(p => p.screen && p.peerId !== state.peerId).map(p => ({
    peerId: p.peerId, participant: p, mine: false, feed: state.remoteScreens[p.peerId], paused: !!state.pausedScreens[p.peerId],
  }));
  if (!state.localScreen) return remote;
  const self = participants.find(p => p.peerId === state.peerId);
  return [...remote, { peerId: state.peerId, participant: self, mine: true, feed: state.localScreen, paused: !state.watchingOwnScreen }];
}

/**
 * The share in focus: the one chosen, while it lasts; else the first one
 * received we still get, else any. Only its audio plays: `audibleScreen`
 * (in `lib/voice.ts`) follows the same rule.
 */
export function mainShare(shares: Share[], chosen: string | null): Share | undefined {
  return shares.find(s => s.peerId === chosen) ?? shares.find(s => !s.mine && !s.paused) ?? shares[0];
}

const shareTitle = (share: Share) => share.mine ? messages.t("yourScreen") : messages.t("screenOf", { name: share.participant?.user.name ?? messages.t("someone") });
const firstName = (share: Share) => share.participant?.user.name.split(" ")[0] ?? messages.t("someone");

/** Frames a second drawn in a screen's thumbnail: enough to follow it, at a fraction of the work. */
const THUMB_FPS = 10;

function ShareFrames({ feed, label, paused, thumb = false }: { feed: ScreenFeed; label: string; paused?: boolean; thumb?: boolean }) {
  return "pull" in feed
    ? <NativeFramePreview active={!paused} pull={feed.pull} label={label} maxFps={thumb ? THUMB_FPS : undefined} onError={ignoreFrameError} />
    : <StreamVideo stream={feed} label={label} fullscreen={false} />;
}

/**
 * Shared screens: one in focus, with its controls above it, and the others
 * (with whoever is not sharing) as thumbnails below. A thumbnail goes to
 * focus on click; its eye stops receiving that screen, which the person
 * sharing stops sending us.
 */
function ScreenStage({ voice, state, participants, paused, strip, end, start }: {
  voice: Voice; state: VoiceState; participants: VoiceParticipant[];
  /** Picture-in-picture draws a screen meanwhile: stop reading frames here. */
  paused: boolean;
  /** The other screens' thumbnails and the people's tiles, in the chosen order. */
  strip: ReactNode;
  /** At the end of the header (open chat). */
  end?: ReactNode;
  /** At the start of the header (on a phone, back to the channel list). */
  start?: ReactNode;
}) {
  const t = useT(messages);
  const stage = useRef<HTMLElement>(null);
  const [fullscreen, toggleFullscreen] = useFullscreen(stage);
  const shares = callShares(state, participants);
  const main = mainShare(shares, state.focusedScreen);
  const picking = state.screen === "picking";
  const title = main ? shareTitle(main) : t("yourScreen");
  // Who watches: everyone else in the call, less who stopped receiving it.
  const viewers = !main ? 0 : main.mine
    ? participants.filter(p => p.peerId !== state.peerId && !state.screenPausedBy[p.peerId]).length
    : participants.filter(p => p.peerId !== main.peerId).length - (main.paused ? 1 : 0);
  const user = main?.participant?.user;
  const annotate = useScreenTools(voice, state, participants, main);
  const volume = main && !main.mine && main.participant?.screenAudio && user
    ? <ScreenVolumeControl name={user.name} setting={state.screenVolumes[user.id] ?? DEFAULT_SCREEN_VOLUME}
      onVolume={value => voice.setScreenVolume(user.id, value)} onMute={() => voice.toggleScreenMute(user.id)} />
    : null;

  return <>
    <header className={styles.stageHeader}>
      {start}
      {main && <LiveTag />}
      <h1>{picking && !main ? t("shareScreen") : title}</h1>
      {main && <span className={styles.viewers}><Users size={16} aria-hidden />{t("watching", { count: viewers })}</span>}
      <span className={styles.callHeaderEnd}>
        {main?.mine && state.screenShare && <small className={styles.screenQuality} aria-label={t("qualityLabel", { quality: screenLabel(state.screenShare) })}>{screenLabel(state.screenShare)}</small>}
        {main?.mine && state.screenAudio && <span className={styles.screenAudioBadge} role="img" aria-label={t("withComputerAudio")} title={t("withComputerAudio")}><Volume2 size={16} /></span>}
        {!main?.paused && volume}
        {annotate.header}
        {main && !main.mine && <button type="button" className={styles.pill} aria-pressed={main.paused} onClick={() => voice.setScreenPaused(main.peerId, !main.paused)}>
          <ReceiveIcon receiving={!main.paused} size={16} />{main.paused ? t("resumeReceiving") : t("stopReceiving")}
        </button>}
        {main?.mine && <button type="button" className={styles.pill} aria-pressed={main.paused} onClick={() => voice.watchOwnScreen(main.paused)}>
          <ReceiveIcon receiving={!main.paused} size={16} />{main.paused ? t("watchOwnScreen") : t("hideOwnScreen")}
        </button>}
        {main && !main.paused && <button type="button" className={`${styles.pill} ${styles.pillIcon}`} aria-pressed={fullscreen}
          aria-label={fullscreen ? t("exitFullscreen") : t("fullscreen")} title={fullscreen ? t("exitFullscreenEsc") : t("fullscreen")} onClick={toggleFullscreen}>
          {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>}
        {end}
      </span>
    </header>

    <section ref={stage} className={styles.stage} aria-label={picking && !main ? t("pickingScreen") : title}>
      {!main && picking && <p className={styles.stageNote} role="status">{t("pickInSystem")}</p>}
      {main?.mine && main.paused && <div className={styles.stopped} role="status">
        <span className={styles.stoppedIcon} aria-hidden><EyeOff size={28} /></span>
        <p className={styles.stoppedTitle}>{t("ownScreenHiddenTitle")}</p>
        <p>{t("ownScreenHiddenHint")}</p>
        <button type="button" className="button primary" onClick={() => voice.watchOwnScreen(true)}>{t("watchOwnScreen")}</button>
      </div>}
      {main && !main.mine && main.paused && <div className={styles.stopped} role="status">
        <span className={styles.stoppedIcon} aria-hidden><EyeOff size={28} /></span>
        <p className={styles.stoppedTitle}>{t("stoppedReceivingTitle", { name: firstName(main) })}</p>
        <p>{t("stoppedReceivingHint")}</p>
        <button type="button" className="button primary" onClick={() => voice.setScreenPaused(main.peerId, false)}>{t("resumeReceiving")}</button>
      </div>}
      {main && !main.paused && (main.feed
        ? <div ref={annotate.frame} className={styles.stageFrames} onDoubleClick={annotate.active ? undefined : toggleFullscreen}>
          <ShareFrames feed={main.feed} label={title} paused={paused && !main.mine} />
          {annotate.layer}
        </div>
        : <p className={styles.stageNote} role="status">{t("receivingScreenOf", { name: main.participant?.user.name ?? t("someone") })}</p>)}
      {annotate.toolbar}
      {main?.mine && !fullscreen && !annotate.drawing && <div className={styles.mineBanner} role="status">
        <MonitorUp size={16} aria-hidden />{t("youAreSharing")}
        <button type="button" className="button danger small" onClick={voice.stopScreen}>{t("stop")}</button>
      </div>}
    </section>

    <ul className={styles.strip} aria-label={t("otherScreens")}>
      {picking && main && <li className={`${styles.thumb} ${styles.thumbNote}`} role="status">{t("pickingAScreen")}</li>}
      {strip}
    </ul>
    {annotate.panel}
  </>;
}

const TOOL_KEY = "noxxie.screenTool";

/**
 * Pointing and drawing on the screen in focus: the split button and the
 * pointers in the header, the layer over the picture, the drawing toolbar and,
 * on our own screen, who may draw.
 */
function useScreenTools(voice: Voice, state: VoiceState, participants: VoiceParticipant[], main: Share | undefined) {
  const t = useT(messages);
  const store = voice.annotations;
  const annotations = useAnnotations(store);
  // State, not a ref: the layer inside measures it once it is there.
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [tool, setToolState] = useState<AnnotationTool>(() => {
    try { return localStorage.getItem(TOOL_KEY) === "draw" ? "draw" : "point"; } catch { return "point"; }
  });
  const setTool = (next: AnnotationTool) => {
    setToolState(next);
    try { localStorage.setItem(TOOL_KEY, next); } catch { /* Kept for this session only. */ }
  };
  const [active, setActive] = useState(false);
  const [pen, setPen] = useState<DrawTool>("pen");
  const [color, setColor] = useState<DrawColor>("red");
  const [panel, setPanel] = useState(false);
  const [asked, setAsked] = useState<Record<string, true>>({});
  const self = participants.find(p => p.peerId === state.peerId);
  // Our own screen keeps its tools (and who asks to draw) while we do not show it here.
  const screen = main && (main.mine || !main.paused) && main.feed ? main.peerId : null;
  const canDraw = !!main && (main.mine || !main.paused) && mayDraw(main.participant, self?.user.id);
  const policy = main?.participant?.draw ?? DEFAULT_POLICY;
  const mustAsk = !!main && !main.mine && !main.paused && policy.mode === "chosen" && !canDraw;
  const pointing = active && tool === "point" && !!screen;
  const drawing = active && tool === "draw" && !!screen && canDraw;
  // On our own screen, with the overlay up over it, we draw there instead of on the preview.
  const desktop = useSyncExternalStore(desktopDrawing.subscribe, desktopDrawing.get);
  const onDesktop = !!main?.mine && desktop.open;
  const drawingHere = drawing && !onDesktop;
  useEffect(() => { if (onDesktop) desktopDrawing.set({ drawing }); }, [onDesktop, drawing]);
  // "Concluir" on the overlay puts the tool down here too.
  const desktopWasDrawing = useRef(false);
  useEffect(() => {
    if (desktopWasDrawing.current && !desktop.drawing && onDesktop) setActive(false);
    desktopWasDrawing.current = desktop.drawing;
  }, [desktop.drawing, onDesktop]);

  const stop = useCallback(() => { store.stopPointing(); store.endStroke(); setActive(false); }, [store]);
  // Pointing or drawing here needs the picture: taking the tool shows our hidden screen, hiding it puts the tool down.
  const hiddenHere = !!main?.mine && main.paused && !onDesktop;
  const start = () => { if (hiddenHere) voice.watchOwnScreen(true); setActive(true); };
  const wasHidden = useRef(hiddenHere);
  useEffect(() => {
    if (hiddenHere && !wasHidden.current) stop();
    wasHidden.current = hiddenHere;
  }, [hiddenHere, stop]);
  // Another screen in focus, or the pen taken away: put the tool down.
  useEffect(() => { stop(); }, [screen, stop]);
  useEffect(() => { if (active && tool === "draw" && !canDraw) { store.endStroke(); setActive(false); } }, [active, tool, canDraw, store]);
  useEffect(() => { if (!main?.mine) setPanel(false); }, [main?.mine]);
  useEffect(() => () => { store.stopPointing(); store.endStroke(); }, [store]);
  useEffect(() => {
    if (!annotations.error) return;
    const timer = setTimeout(() => store.clearError(), 5000);
    return () => clearTimeout(timer);
  }, [annotations.error, store]);
  useEffect(() => {
    if (!pointing && !drawing) return;
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") { stop(); return; }
      if (drawing && screen && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        store.undo(screen);
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [pointing, drawing, screen, store, stop]);

  if (!main) return { frame: setFrame, active: false, drawing: false, header: null, layer: null, toolbar: null, panel: null };
  const owner = main.mine ? t("you") : main.participant?.user.name.split(" ")[0] ?? t("someone");
  const others = participants.filter(p => p.user.id !== self?.user.id && !participants.slice(0, participants.indexOf(p)).some(q => q.user.id === p.user.id));
  const pointers = screen ? Object.values(annotations.pointers[screen] ?? {}) : [];

  // Only once the picture arrived: there is nothing to point at before.
  const header = screen && <>
    <PointersBadge pointers={pointers} participants={participants} selfPointing={pointing} />
    <ToolButton tool={tool} active={pointing || drawing} canDraw={canDraw} mustAsk={mustAsk} asked={!!asked[main.peerId]} owner={owner} mine={main.mine}
      requests={main.mine ? annotations.asks.length : 0}
      onToggle={() => pointing || drawing ? stop() : start()}
      onPick={next => { if (next !== tool) { store.stopPointing(); store.endStroke(); } setTool(next); start(); }}
      onAsk={() => { store.ask(main.peerId); setAsked(previous => ({ ...previous, [main.peerId]: true })); }}
      onPermissions={() => setPanel(true)} />
  </>;
  const layer = screen && !main.paused && <AnnotationLayer frame={frame} screen={screen} store={store} annotations={annotations} participants={participants}
    selfId={self?.user.id} active={pointing || drawingHere} tool={tool} pen={pen} color={color} />;
  const toolbar = drawingHere && screen && <DrawToolbar pen={pen} color={color} mine={main.mine} onPen={setPen} onColor={setColor}
    onUndo={() => store.undo(screen)} onClear={() => main.mine ? store.clearAll(screen) : store.clearMine(screen)} onDone={stop} />;
  const panelElement = <>
    {annotations.error && <div className="floating-notice" role="alert">{annotations.error}</div>}
    {panel && main.mine && <DrawPermissions policy={policy} people={others} selfName={self?.user.name ?? t("you")} selfAvatar={self?.user.avatar}
      requests={annotations.asks} onPolicy={(mode, allowed) => store.setPolicy(mode, allowed)}
      onAllow={userId => store.allow(policy, userId)} onDeny={userId => store.dismiss(userId)}
      onClearMine={() => store.clearMine(main.peerId)} onClearAll={() => store.clearAll(main.peerId)} onClose={() => setPanel(false)} />}
  </>;
  return { frame: setFrame, active: pointing || drawingHere, drawing: drawingHere, header, layer, toolbar, panel: panelElement };
}

/** Dragging (with springs) and Alt + arrows, the same for screens and tiles in the strip. */
function reorderProps(reorder: Reorder, keyTarget: (event: KeyboardEvent<HTMLLIElement>) => boolean) {
  return {
    ...reorder.item,
    onKeyDown: (event: KeyboardEvent<HTMLLIElement>) => {
      if (!event.altKey || !keyTarget(event)) return;
      const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      reorder.onMove(step);
    },
  };
}

/** Thumbnail of a screen out of focus: click to focus it, the eye to stop receiving it. */
function ShareThumb({ share, voice, paused, reorder, onFocus }: {
  share: Share; voice: Voice; paused: boolean; reorder: Reorder;
  /** Also takes whoever is in the spotlight out of it. */
  onFocus?: () => void;
}) {
  const t = useT(messages);
  const label = shareTitle(share);
  return <li className={styles.thumb}
    {...reorderProps(reorder, event => (event.target as HTMLElement).dataset.reorder !== undefined)}>
    {share.paused
      ? <span className={styles.thumbStopped} aria-hidden><EyeOff size={26} /></span>
      : share.feed ? <ShareFrames feed={share.feed} label={label} paused={paused} thumb /> : <span className={styles.thumbStopped} aria-hidden><LoaderCircle size={22} className="spin" /></span>}
    <button type="button" className={styles.thumbOpen} title={t("focus")} data-reorder=""
      aria-label={share.mine ? t("focusMine") : t(share.paused ? "focusOtherPaused" : "focusOther", { name: share.participant?.user.name ?? t("someone") })}
      onClick={() => { onFocus?.(); voice.focusScreen?.(share.peerId); }} />
    {share.mine
      ? <button type="button" className={styles.thumbEye} aria-pressed={share.paused}
        aria-label={t(share.paused ? "watchOwnScreen" : "hideOwnScreen")} title={t(share.paused ? "watchOwnScreen" : "hideOwnScreen")}
        onClick={() => voice.watchOwnScreen(share.paused)}><ReceiveIcon receiving={!share.paused} size={16} /></button>
      : <button type="button" className={styles.thumbEye} aria-pressed={share.paused}
        aria-label={t(share.paused ? "resumeReceivingFrom" : "stopReceivingFrom", { name: firstName(share) })}
        title={t(share.paused ? "resumeReceivingFrom" : "stopReceivingFrom", { name: firstName(share) })}
        onClick={() => voice.setScreenPaused(share.peerId, !share.paused)}><ReceiveIcon receiving={!share.paused} size={16} /></button>}
    <span className={styles.thumbName}><MonitorUp size={12} aria-hidden /><span>{share.mine ? t("yourScreen") : share.participant?.user.name ?? t("screen")}</span></span>
  </li>;
}

/** Bars and color for a round trip, like a phone's signal indicator. */
export function signalLevel(ms: number | null | undefined): { Icon: LucideIcon; tone: string } {
  if (ms === null || ms === undefined) return { Icon: SignalZero, tone: "unknown" };
  if (ms < 80) return { Icon: Signal, tone: "good" };
  if (ms < 150) return { Icon: SignalHigh, tone: "good" };
  if (ms < 300) return { Icon: SignalMedium, tone: "fair" };
  return { Icon: SignalLow, tone: "poor" };
}

/** "direct connection (IPv6)", "via TURN (IPv4)"… */
export function routeLabel(route: ConnectionRoute) {
  const how = messages.t(route.relay ? "routeRelay" : "routeDirect");
  return route.family ? `${how} (${route.family === "ipv6" ? "IPv6" : "IPv4"})` : how;
}

/** Connection quality to a participant (to the server, for us); hover for the ping and the route. */
function SignalBadge({ voice, peerId, self }: { voice: Voice; peerId: string; self: boolean }) {
  const t = useT(messages);
  // Its own subscription: a new round trip redraws this badge, not the call.
  const latency = useSyncExternalStore(voice.subscribeLatency, voice.getLatency);
  const ms = self ? latency.server : latency.peers[peerId] ?? null;
  const { Icon, tone } = signalLevel(ms);
  const value = typeof ms === "number" ? `${ms} ms` : t("measuring");
  const route = self ? undefined : latency.routes[peerId];
  const text = self ? t("pingServer", { value }) : [t("ping", { value }), route && routeLabel(route)].filter(Boolean).join(" · ");
  return <span className={`${styles.tileSignal} ${tone}`} tabIndex={0} aria-label={text}>
    <Icon size={14} aria-hidden />
    <span className={styles.tileTooltip} role="tooltip">{text}</span>
  </span>;
}

/** Strip orders chosen by dragging, per channel; in memory only, by user ID (screens: `screen:` + user ID). */
const tileOrders = new Map<string, string[]>();

/** Items in the chosen order (by `key`); anything not ordered yet goes last. */
export function arrange<T>(items: T[], order: string[], key: (item: T) => string): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return items
    .map((item, index) => ({ item, rank: rank.get(key(item)) ?? order.length + index }))
    .sort((a, b) => a.rank - b.rank)
    .map(entry => entry.item);
}

/** Participants in the chosen order; anyone not ordered yet goes last. */
export function arrangeTiles<T extends { user: { id: string } }>(participants: T[], order: string[]): T[] {
  return arrange(participants, order, participant => participant.user.id);
}

/** `ids` with the item at `from` moved to `to`. */
export function moveTile(ids: string[], from: number, to: number): string[] {
  if (from < 0 || to < 0 || from === to) return ids;
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

interface Reorder {
  /** Ref and pointer handlers of the card, from useSpringReorder. */
  item: SpringReorderItem;
  /** Moves the tile by `step` places (keyboard). */
  onMove: (step: number) => void;
}

/** How someone is silenced: by the moderation (everyone sees it) or by us, for us only. */
export function silencedLabel(participant: VoiceParticipant, localMuted: boolean) {
  if (participant.serverMuted) return messages.t("mutedByModeration");
  return localMuted ? messages.t("mutedForYou") : null;
}

/** A click on these, inside a tile, does what they do instead of the spotlight. */
const OWN_CLICK = "button, a, input, select, textarea, [role='tooltip'], [tabindex]:not(li)";

function Tile({ participant, speakers, self, camera, feed, latency, reorder, localMuted = false, actions = [], onSpotlight }: {
  participant: VoiceParticipant; self: boolean;
  /** Who speaks in our call. */
  speakers: SpeakingSource;
  /** Puts this person in (or out of) the spotlight; only in the call. */
  onSpotlight?: () => void;
  /** We silenced this person's voice for us. */
  localMuted?: boolean;
  /** Volume and moderation entries of the right-click menu. */
  actions?: MenuEntry[];
  /** The camera is on (for us: sending). */
  camera: boolean;
  feed: VideoFeed | null | undefined;
  /** While in the call: where the round trip shown on the tile is read. */
  latency?: Voice;
  reorder: Reorder;
}) {
  const t = useT(messages);
  const speaking = useSpeaking(speakers, participant.peerId);
  const name = participant.user.name;
  const video = camera && feed;
  const menu = useUserMenu();
  // Speaking while we silenced them: the ring blinks red instead of green.
  const classes = [styles.callTile, speaking && "is-speaking", speaking && localMuted && "is-muted-speaking", video && styles.hasVideo];
  const spotlight = onSpotlight && ((event: MouseEvent<HTMLLIElement>) => {
    // The second click of a double click: the first one already chose.
    if (event.detail > 1 || (event.target as HTMLElement).closest(OWN_CLICK)) return;
    onSpotlight();
  });
  return <li className={classes.filter(Boolean).join(" ")} tabIndex={0} onContextMenu={event => menu.open(event, participant.user, { actions })}
    onClick={spotlight}
    aria-label={t(self ? "tileSelf" : "tile", { name })}
    {...reorderProps(reorder, event => event.target === event.currentTarget)}>
    {video
      // Our own camera is mirrored, as in any video call; others see it as is.
      ? <CameraVideo feed={feed} label={self ? t("yourCamera") : t("cameraOf", { name })} mirrored={self} />
      : <Avatar name={name} src={participant.user.avatar} still={participant.user.avatarStill} size="xl" />}
    {latency && <SignalBadge voice={latency} peerId={participant.peerId} self={self} />}
    {camera && !feed && <span className={styles.tileLoading} role="status"><Video size={14} />{t("loadingCamera")}</span>}
    {participant.screen && <span className={styles.tileBadge}><MonitorUp size={14} aria-label={t("sharingScreen")} /></span>}
    <span className="tile-name">
      {participant.serverMuted
        ? <ShieldOff size={14} aria-label={t("mutedByModeration")}><title>{t("mutedByModeration")}</title></ShieldOff>
        : participant.muted && <MicOff size={14} aria-label={t("micOff")} />}
      {participant.deafened && <VolumeX size={14} aria-label={t("audioOff")} />}
      {localMuted && <VolumeOff size={14} aria-label={t("mutedForYou")}><title>{t("mutedForYou")}</title></VolumeOff>}
      <span><ProfileButton user={participant.user} />{self ? ` ${t("youSuffix")}` : ""}</span>
    </span>
    {speaking && <span className="sr-only">{localMuted ? t("speakingMutedForYou") : t("speaking")}</span>}
    {menu.element}
  </li>;
}

/**
 * The voice entries of someone's menu, wherever they show up in a room (the
 * call's tiles, the room list): our volume for their voice, and what the
 * moderation may do to them in that room. Render `element` for the move
 * dialog and errors.
 */
export function useVoiceActions(voice: Voice | undefined, state: VoiceState, rooms: Channel[]) {
  const t = useT(messages);
  const roles = useServerRoles();
  const [moving, setMoving] = useState<{ person: VoiceParticipant; room: Channel } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(""), 5000);
    return () => clearTimeout(timer);
  }, [error]);

  const actionsFor = (p: VoiceParticipant, room: Channel, isSelf: boolean): MenuEntry[] => {
    if (isSelf || !voice) return [];
    const id = p.user.id;
    const setting = state.voiceVolumes[id] ?? DEFAULT_VOICE_VOLUME;
    const run = (action: () => Promise<unknown>) => { setError(""); void action().catch(cause => setError(message(cause))); };
    const moves = canModerateVoice(roles, id, "moveMembers");
    const others = rooms.some(other => other.id !== room.id);
    return [
      { slider: true, label: t("voiceVolume"), value: Math.round(setting.volume * 100), min: 0, max: MAX_VOICE_VOLUME * 100, step: 5,
        format: value => `${value}%`, onChange: value => voice.setVoiceVolume(id, value / 100) },
      { label: setting.muted ? t("unmuteForMe") : t("muteForMe"), icon: setting.muted ? Volume2 : VolumeOff, onSelect: () => voice.toggleVoiceMute(id) },
      SEPARATOR,
      canModerateVoice(roles, id, "muteMembers") && {
        label: p.serverMuted ? t("serverUnmute") : t("serverMute"), icon: p.serverMuted ? Mic : ShieldOff,
        onSelect: () => run(() => api.voiceMute(room.id, id, !p.serverMuted)),
      },
      moves && others && { label: t("moveToRoom"), icon: ArrowRightLeft, onSelect: () => setMoving({ person: p, room }) },
      moves && { label: t("disconnectFromCall"), icon: PhoneOff, danger: true, onSelect: () => run(() => api.voiceDisconnect(room.id, id)) },
    ];
  };

  const element = <>
    {error && <div className="floating-notice" role="alert">{error}</div>}
    {moving && <MoveDialog channel={moving.room} person={moving.person} rooms={rooms.filter(other => other.id !== moving.room.id)} onClose={() => setMoving(null)} />}
  </>;
  return { actionsFor, element };
}

/** Picks the voice room someone is moved to; their app joins it and tells them who moved them. */
function MoveDialog({ channel, person, rooms, onClose }: { channel: Channel; person: VoiceParticipant; rooms: Channel[]; onClose: () => void }) {
  const t = useT(messages);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  const [to, setTo] = useState(rooms[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal?.();
    return () => dialog?.close?.();
  }, []);

  async function confirm() {
    if (!to) return;
    setBusy(true);
    setError("");
    try { await api.voiceMove(channel.id, person.user.id, to); onClose(); }
    catch (cause) { setError(message(cause)); setBusy(false); }
  }

  const name = person.user.name;
  return <dialog ref={ref} className="action-dialog" aria-labelledby="move-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <form method="dialog" onSubmit={event => { event.preventDefault(); void confirm(); }}>
      <div className="dialog-heading"><h2 id="move-title">{t("moveTitle", { name })}</h2></div>
      <p className="lede">{t("moveLede", { name, room: channel.name })}</p>
      <div className="field"><label htmlFor="move-room">{t("voiceRoom")}</label>
        <select id="move-room" autoFocus value={to} disabled={busy} onChange={event => setTo(event.target.value)}>
          {rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
        </select>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button secondary" onClick={onClose}>{tc("cancel")}</button>
        <button type="submit" className="button primary" disabled={busy || !to}><ArrowRightLeft size={16} />{busy ? t("moving") : t("move")}</button>
      </div>
    </form>
  </dialog>;
}

/** `realtime`, `revision`, `self` and `members` feed the room chat, as in a text channel. */
const CHAT_MIN = 300;
const CHAT_MAX = 640;
export function VoiceChannel({ channel, voice, state, participants, online, realtime, revision, self, members, rooms = [], pip = false, onBack, onPanel, back }: {
  channel: Channel; voice: Voice; state: VoiceState; participants: VoiceParticipant[]; online: boolean;
  realtime: Realtime; revision: number; self?: User; members?: User[];
  /** The server's voice rooms, to move someone to. */
  rooms?: Channel[];
  /** The window floats one screen in picture-in-picture meanwhile. */
  pip?: boolean;
  /** "Voltar para geral" after leaving: the server's first text channel. */
  onBack?: () => void;
  /** Width of the open chat panel, or null when closed, so the screen around leaves room for it. */
  onPanel?: (width: number | null) => void;
  /** On a phone, the way back to the channel list, at the start of the header. */
  back?: ReactNode;
}) {
  const t = useT(messages);
  const compact = useCompact();
  const active = state.channel?.id === channel.id && state.status !== "error";
  // Remembered, so leaving for a text channel and coming back keeps the chat as it was.
  // On a phone the chat covers the whole room, so it starts closed and isn't remembered.
  const [chatOpen, setChatOpenState] = useState(() => {
    if (isCompact()) return false;
    try { return localStorage.getItem("noxxie.roomChatOpen") !== "0"; } catch { return true; }
  });
  const setChatOpen = (next: boolean) => {
    setChatOpenState(next);
    if (isCompact()) return;
    try { localStorage.setItem("noxxie.roomChatOpen", next ? "1" : "0"); } catch { /* Kept for this session only. */ }
  };
  const [chatWidth, setChatWidth] = usePanelWidth("noxxie.roomChatWidth", 360, CHAT_MIN, CHAT_MAX);
  // Popped out, the chat lives in a window of its own; closing that window docks it back here.
  const poppedOut = useRoomChatWindow(channel.id);
  const [popOutError, setPopOutError] = useState(false);
  useEffect(() => { setPopOutError(false); }, [channel.id]);
  const popOut = () => {
    if (!channel.serverId) return;
    setPopOutError(false);
    void roomChatWindow.open({ serverId: channel.serverId, channelId: channel.id }, channel.name).then(() => setChatOpen(true), () => setPopOutError(true));
  };
  const showPanel = chatOpen && !poppedOut;
  const panelWidth = showPanel ? chatWidth : null;
  useEffect(() => { onPanel?.(panelWidth); }, [onPanel, panelWidth]);
  useEffect(() => () => onPanel?.(null), [onPanel]);
  const since = active && state.since !== null ? new Date(state.since) : null;
  // Left the call from this screen: say so (with a way back in) instead of the lobby.
  const [left, setLeft] = useState(false);
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active && !state.channel) setLeft(true);
    if (active) setLeft(false);
    wasActive.current = active;
  }, [active, state.channel]);
  useEffect(() => { setLeft(false); wasActive.current = state.channel?.id === channel.id; }, [channel.id]);
  const [order, setOrder] = useState(() => tileOrders.get(channel.id) ?? []);
  useEffect(() => { setOrder(tileOrders.get(channel.id) ?? []); }, [channel.id]);
  const sharing = active && (!!state.localScreen || state.screen === "picking" || participants.some(p => p.screen && p.peerId !== state.peerId));
  // Who we put in the spotlight (by peer), with the camera on or off: only ours to see.
  const [spotlight, setSpotlight] = useState<string | null>(null);
  useEffect(() => { setSpotlight(null); }, [channel.id]);
  const spotlit = spotlight && active ? participants.find(p => p.peerId === spotlight) : undefined;
  // Someone who left (or our leaving the call) ends the spotlight for good, even if they come back.
  useEffect(() => { if (spotlight && !spotlit) setSpotlight(null); }, [spotlight, spotlit]);
  const toggleSpotlight = (peerId: string) => setSpotlight(current => current === peerId ? null : peerId);
  // While sharing, the strip holds the screens out of focus too, ordered with the people;
  // with someone in the spotlight, every screen (and not that person).
  const shares = sharing ? callShares(state, participants) : [];
  const main = mainShare(shares, state.focusedScreen);
  type Item = { key: string; share: Share } | { key: string; participant: VoiceParticipant };
  const items = arrange<Item>([
    ...shares.filter(share => spotlit || share !== main).map(share => ({ key: `screen:${share.participant?.user.id ?? share.peerId}`, share })),
    ...participants.filter(participant => participant !== spotlit).map(participant => ({ key: participant.user.id, participant })),
  ], order, item => item.key);
  const keys = items.map(item => item.key);
  // While a card is held the order follows it; it is kept once dropped.
  const springs = useSpringReorder(keys, (next, done) => {
    if (done) tileOrders.set(channel.id, next);
    setOrder(next);
  });
  const reorderFor = (key: string, index: number): Reorder => ({
    item: springs.item(key),
    onMove: step => springs.reorder(moveTile(keys, index, Math.max(0, Math.min(keys.length - 1, index + step)))),
  });

  const selfUser = self;
  const voiceActions = useVoiceActions(voice, state, rooms);
  const actionsFor = (p: VoiceParticipant, isSelf: boolean): MenuEntry[] => [
    active && (spotlight === p.peerId
      ? { label: t("unspotlight"), icon: PinOff, onSelect: () => setSpotlight(null) }
      : { label: t("spotlight"), icon: Pin, onSelect: () => setSpotlight(p.peerId) }),
    SEPARATOR,
    ...voiceActions.actionsFor(p, channel, isSelf),
  ];

  const openChat = poppedOut
    ? <button className={`button small ${styles.openChat}`} aria-label={t("showChatWindowLabel")} onClick={popOut}><MessageSquareText size={16} />{t("showChatWindow")}</button>
    : !chatOpen && <button className={`button small ${styles.openChat}`} aria-label={t("openRoomChat")} onClick={() => setChatOpen(true)}><MessageSquareText size={16} />{t("openChat")}</button>;
  const stripElements = items.map((item, index) => {
    if ("share" in item) return <ShareThumb key={item.key} share={item.share} voice={voice} paused={pip} reorder={reorderFor(item.key, index)} onFocus={() => setSpotlight(null)} />;
    const p = item.participant;
    const self = !!state.peerId && p.peerId === state.peerId;
    const camera = cameraOn(p, state, active);
    const feed = self ? state.localCamera : state.remoteCameras[p.peerId];
    // Our account on another device counts as us too.
    const isSelf = self || (!!selfUser && p.user.id === selfUser.id);
    return <Tile key={p.peerId} participant={p} speakers={voice} self={self} camera={camera} feed={feed} latency={active ? voice : undefined}
      localMuted={!isSelf && !!state.voiceVolumes[p.user.id]?.muted} actions={actionsFor(p, isSelf)} reorder={reorderFor(item.key, index)}
      onSpotlight={active ? () => toggleSpotlight(p.peerId) : undefined} />;
  });

  return <div className={styles.callLayout}>
    <section className={`${styles.callStage} ${sharing || spotlit ? styles.sharing : ""}`} aria-label={t("callIn", { name: channel.name })}>
      {spotlit
        ? <SpotlightStage participant={spotlit} self={spotlit.peerId === state.peerId} camera={cameraOn(spotlit, state, active)}
          feed={spotlit.peerId === state.peerId ? state.localCamera : state.remoteCameras[spotlit.peerId]}
          speakers={voice} sharing={sharing} strip={stripElements} onExit={() => setSpotlight(null)} end={openChat} start={back} />
        : sharing
        ? <ScreenStage voice={voice} state={state} participants={participants} paused={pip} strip={stripElements} end={openChat} start={back} />
        : <>
          <header className={styles.callHeader}>
            {back ?? <Volume2 size={20} />}
            <h1>{channel.name}</h1>
            <span>{t("people", { count: participants.length })}</span>
            <span className={styles.callHeaderEnd}>
              {active && since && <span>{t("since", { time: formatTime(since) })}</span>}
              {openChat}
            </span>
          </header>
          {participants.length > 0 && !left && <ul className={`${styles.callGrid} count-${Math.min(participants.length, 9)}`} aria-label={t("participants")}>
            {stripElements}
          </ul>}
        </>}

      {!active && left && <div className={`${styles.callLobby} ${styles.callLeft}`}>
        <h2>{t("youLeft", { name: channel.name })}</h2>
        <p>{t("chatContinues")}</p>
        <div className="button-row">
          <button className="button primary" disabled={!online} onClick={() => void voice.join(channel)}>{t("joinAgain")}</button>
          {onBack && <button className="button on-video" onClick={onBack}>{t("backToGeneral")}</button>}
        </div>
      </div>}
      {!active && !left && <div className={styles.callLobby}>
        {!participants.length && <><span className={styles.lobbyIcon}><Headphones size={30} /></span><h2>{t("nobodyYet")}</h2></>}
        <p>{state.channel?.id === channel.id && state.status === "error" ? state.error : t("joinHint")}</p>
        <button className="button primary large" disabled={!online} onClick={() => void voice.join(channel)}><Headphones size={18} />{t("joinVoice")}</button>
        {!online && <small>{t("waitingServer")}</small>}
      </div>}
      {active && state.status !== "connected" && <p className={styles.callProgress} role="status"><LoaderCircle size={16} className="spin" />{t(voiceStatusKeys[state.status])}</p>}
      {voiceActions.element}
    </section>

    {/* Only the panel closes: the call goes on. */}
    {showPanel && <FloatingPanel title={t("roomChat")} label={t("callChat")} closeLabel={t("closeRoomChat")} width={chatWidth} min={CHAT_MIN} max={CHAT_MAX}
      onResize={setChatWidth} onClose={() => setChatOpen(false)}
      // A phone has no windows to pop the chat out into.
      actions={channel.serverId && !compact && <button type="button" className="icon-button small" onClick={popOut} aria-label={t("undockChat")} title={t("undockChat")}>
        <ExternalLink size={18} /></button>}>
      {popOutError && <p className={styles.popOutError} role="alert">{t("popOutFailed")}</p>}
      <div className={styles.roomChat}>
        <TextChannel key={channel.id} channel={channel} realtime={realtime} revision={revision} self={self} members={members} room />
      </div>
    </FloatingPanel>}
  </div>;
}

export function VoiceDevices({ voice, state }: { voice: Voice; state: VoiceState }) {
  // The native call engine opens any output itself.
  const t = useT(messages);
  const sinkSupported = state.native || (typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype);
  return <section aria-labelledby="call-devices-title">
    <h2 id="call-devices-title" className="settings-section-title">{t("voiceSection")}</h2>
    <div className="field-grid">
      <div className="field"><label htmlFor="call-input">{t("microphone")}</label>
        <GlideSelect id="call-input" value={state.inputId} disabled={state.deviceBusy || state.status === "connecting"} onChange={id => void voice.setInput(id)}
          options={[
            { value: "", label: t("systemDefault") },
            ...(state.inputId && !state.devices.some(d => d.deviceId === state.inputId) ? [{ value: state.inputId, label: t("unavailableDevice") }] : []),
            ...state.devices.filter(d => d.kind === "audioinput" && d.deviceId).map((d, i) => ({ value: d.deviceId, label: d.label || t("microphoneN", { n: i + 1 }) })),
          ]} />
      </div>
      <div className="field"><label htmlFor="call-output">{t("audioOutput")}</label>
        <GlideSelect id="call-output" value={state.outputId} disabled={!sinkSupported || state.deviceBusy} onChange={id => void voice.setOutput(id)}
          options={[
            { value: "", label: t("systemDefault") },
            ...state.devices.filter(d => d.kind === "audiooutput" && d.deviceId).map((d, i) => ({ value: d.deviceId, label: d.label || t("outputN", { n: i + 1 }) })),
          ]} />
        {!sinkSupported && <small>{t("defaultOutputOnly")}</small>}
      </div>
    </div>
    <p className="field-help">{state.native ? t("usedInCalls") : t("usedInCallsAuthorize")} <button className="link-button" onClick={() => void voice.refreshDevices()}>{t("refreshList")}</button></p>
    {state.error && !state.channel && <p className="inline-error" role="alert">{state.error}</p>}
  </section>;
}
