import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  Check, ChevronUp, Cloud, DoorOpen, HeadphoneOff, Headphones, Home, LayoutGrid, LoaderCircle, LogIn, MessageCircle, Mic, MicOff, MonitorOff, MonitorUp, MoreHorizontal,
  PhoneOff, Plus, Search, Settings2, Video, VideoOff,
} from "lucide-react";
import type { ChosenStatus, Server, User } from "@noxxie/shared";
import { CHOSEN_STATUSES, statusLabel } from "@/lib/presence";
import { desktopOverlay } from "@/lib/desktopOverlay";
import { CAMERA_QUALITIES, screenLabel, type CameraQuality, type Voice, type VoiceState } from "@/lib/voice";
import { CallChip } from "@/features/voice/CallNav";
import { ScreenShareDialog } from "@/features/voice/ScreenShareDialog";
import { UpdateButton } from "@/features/settings/UpdateDialog";
import { Avatar, Badge, unreadLabel } from "@/shared/ui";
import { GlideMenu } from "@/shared/GlideMenu";
import { ShortcutHint, useAriaShortcuts } from "@/shared/ShortcutHint";
import { WarmTooltip, WarmTooltipGroup } from "@/shared/WarmTooltip";
import { PulseIcon } from "@/shared/PulseIcon";
import { useT } from "@/i18n";
import { workspace } from "@/locales/workspace";
import styles from "./AppBar.module.css";

/**
 * Shares the screen in the call. Each time, a dialog asks for the quality,
 * the frame rate and whether the computer's audio goes with it.
 */
export function ScreenButton({ voice, state, onAsk }: {
  voice: Voice; state: VoiceState;
  /** Opens the dialog elsewhere (the workspace, which the shortcut also uses); without it, the button opens its own. */
  onAsk?: () => void;
}) {
  const t = useT(workspace);
  const [asking, setAsking] = useState(false);
  if (!state.screenSupported) {
    return <button className="bar-button" disabled aria-label={t("screenUnavailableLabel")} title={t("screenUnavailableHint")}><MonitorUp size={20} /></button>;
  }
  const active = state.screen !== "idle";
  const shared = state.screenShare ? screenLabel(state.screenShare) : "";
  const sharing = shared && state.screenAudio ? t("screenWithAudio", { screen: shared }) : shared;
  const label = state.screen === "picking" ? t("cancelScreenPick")
    : active ? (sharing ? t("stopScreenSharingDetails", { details: sharing }) : t("stopScreenSharing")) : t("shareScreen");
  return <>
    <ShortcutHint command="screen" label={label}>
      <button className={`bar-button ${state.screen === "live" ? "current" : ""}`} aria-label={label} aria-pressed={active}
        disabled={!active && state.status !== "connected"} onClick={() => (active ? voice.stopScreen() : onAsk ? onAsk() : setAsking(true))}>
        <PulseIcon>{active ? <MonitorOff size={20} /> : <MonitorUp size={20} />}</PulseIcon>
      </button>
    </ShortcutHint>
    {asking && <ScreenAskDialog voice={voice} state={state} onClose={() => setAsking(false)} />}
  </>;
}

/** Asks the quality, frame rate, audio and who may draw, then shares the screen. */
export function ScreenAskDialog({ voice, state, onClose }: { voice: Voice; state: VoiceState; onClose: () => void }) {
  const self = state.participants.find(p => p.peerId === state.peerId)?.user.id;
  // One entry per account: someone may be in the call from two apps.
  const people = state.participants.filter((p, i, all) => p.user.id !== self && all.findIndex(q => q.user.id === p.user.id) === i);
  return <ScreenShareDialog people={people} overlaySupported={desktopOverlay.supported()}
    initial={{ quality: state.screenQuality, frameRate: state.screenFrameRate, audio: state.shareAudio, draw: state.drawPolicy, overlay: state.screenOverlay }}
    onClose={onClose}
    onShare={options => { onClose(); void voice.startScreen(options); }} />;
}

/** Why the camera button is dimmed (or failed), as a title and a hint; null when it's fine. */
export function cameraNotice(state: VoiceState): { title: string; hint: string } | null {
  if (state.camera !== "idle") return null;
  const t = workspace.t;
  if (state.cameraPresence === "none") return { title: t("cameraNone"), hint: t("cameraNoneHint") };
  if (state.cameraPresence === "missing") {
    return { title: t("cameraMissing", { camera: state.cameraLabel || t("selectedCamera") }), hint: t("cameraMissingHint") };
  }
  if (state.cameraError) return { title: t("cameraFailed"), hint: state.cameraError };
  return null;
}

/**
 * Turns our webcam on or off in the call. The arrow opens the camera and
 * quality to use; they apply the next time it turns on (or at once, if on).
 * Without a webcam the button dims and says why on hover or focus; the arrow
 * stays usable to pick another one.
 */
export function CameraButton({ voice, state, menuOpen, onMenu, onPicked }: {
  voice: Voice; state: VoiceState; menuOpen: boolean; onMenu: () => void; onPicked: () => void;
}) {
  const t = useT(workspace);
  if (!state.cameraSupported) {
    return <button className="bar-button" disabled aria-label={t("cameraUnsupportedLabel")} title={t("cameraUnsupportedHint")}><Video size={20} /></button>;
  }
  const on = state.camera !== "idle";
  const notice = cameraNotice(state);
  const unavailable = !on && (state.cameraPresence === "none" || state.cameraPresence === "missing");
  const label = state.camera === "starting" ? t("cancelCamera") : on ? t("turnOffCamera") : unavailable ? t("cameraUnavailable") : t("turnOnCamera");
  const pick = (action: () => void) => () => { onPicked(); action(); };
  const hasChosen = !state.cameraId || state.cameras.some(camera => camera.deviceId === state.cameraId);
  const off = !on && !unavailable;
  // Clicking a dimmed button only looks for the webcam again (and turns it on if it's back).
  const toggle = () => (on ? voice.stopCamera() : void voice.startCamera());
  const button = <button className={`bar-button ${off ? "off" : ""} ${unavailable ? "unavailable" : ""}`} aria-label={label} aria-pressed={on}
    aria-disabled={unavailable || undefined} aria-describedby={notice ? "camera-notice" : undefined}
    disabled={!on && state.status !== "connected"} onClick={toggle}>
    <PulseIcon>{state.camera === "starting" ? <LoaderCircle size={20} className="spin" /> : on ? <Video size={20} /> : <VideoOff size={20} />}</PulseIcon>
  </button>;
  return <div className={styles.splitButton}>
    {notice
      ? <span className={styles.barTipAnchor}>
        {button}
        <span id="camera-notice" role="tooltip" className={styles.barTip}>
          <strong>{notice.title}</strong><span>{notice.hint}</span>
        </span>
      </span>
      : <ShortcutHint command="camera" label={label} anchorClassName={styles.barTipAnchor}>{button}</ShortcutHint>}
    <div className="menu-anchor">
      <WarmTooltip content={t("cameraAndQuality")} disabled={menuOpen}>
        <button className={`bar-button narrow ${off ? "off" : ""}`} aria-haspopup="menu" aria-expanded={menuOpen} aria-label={t("chooseCamera")}
          onClick={() => { if (!menuOpen) void voice.refreshCameras(); onMenu(); }}><ChevronUp size={16} /></button>
      </WarmTooltip>
      {menuOpen && <GlideMenu className="popover-menu" role="menu" aria-label={t("cameraAndQuality")}>
        <span className="menu-label">{t("camera")}</span>
        <button role="menuitemradio" aria-checked={!state.cameraId} onClick={pick(() => voice.setCamera(""))}><span>{t("defaultCamera")}</span>{!state.cameraId && <Check size={16} />}</button>
        {state.cameras.map(camera => <button key={camera.deviceId} role="menuitemradio" aria-checked={camera.deviceId === state.cameraId} onClick={pick(() => voice.setCamera(camera.deviceId))}>
          <span>{camera.label}</span>{camera.deviceId === state.cameraId && <Check size={16} />}
        </button>)}
        {!hasChosen && <p className="menu-empty">{t("chosenCameraMissing")}</p>}
        <hr />
        <span className="menu-label">{t("quality")}</span>
        {(Object.keys(CAMERA_QUALITIES) as CameraQuality[]).map(quality => <button key={quality} role="menuitemradio" aria-checked={quality === state.cameraQuality} onClick={pick(() => voice.setCameraQuality(quality))}>
          <span>{CAMERA_QUALITIES[quality].label}</span>{quality === state.cameraQuality && <Check size={16} />}
        </button>)}
      </GlideMenu>}
    </div>
  </div>;
}

/**
 * Mutes or unmutes the microphone. The arrow opens the input and output
 * devices, which switch in the middle of the call without leaving it.
 */
export function MicButton({ voice, state, menuOpen, onMenu, onPicked, onVoiceSettings }: {
  voice: Voice; state: VoiceState; menuOpen: boolean; onMenu: () => void; onPicked: () => void; onVoiceSettings: () => void;
}) {
  const t = useT(workspace);
  const silent = state.muted || state.deafened;
  const label = state.muted ? t("unmute") : t("mute");
  const pick = (action: () => void) => () => { onPicked(); action(); };
  const inputs = state.devices.filter(device => device.kind === "audioinput" && device.deviceId);
  const outputs = state.devices.filter(device => device.kind === "audiooutput" && device.deviceId);
  // The native call engine opens any output itself.
  const sinkSupported = state.native || (typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype);
  const inputMissing = !!state.inputId && !inputs.some(device => device.deviceId === state.inputId);
  const outputMissing = !!state.outputId && !outputs.some(device => device.deviceId === state.outputId);
  const inputLocked = state.deviceBusy || state.status === "connecting";
  const option = (device: MediaDeviceInfo, index: number, current: string, fallback: "micFallback" | "outputFallback", choose: (id: string) => Promise<void>, disabled: boolean) =>
    <button key={device.deviceId} role="menuitemradio" aria-checked={device.deviceId === current} disabled={disabled} onClick={pick(() => void choose(device.deviceId))}>
      <span>{device.label || t(fallback, { number: index + 1 })}</span>{device.deviceId === current && <Check size={16} />}
    </button>;
  return <div className={styles.splitButton}>
    <ShortcutHint command="mute" label={label} anchorClassName={styles.barTipAnchor}>
      <button className={`bar-button ${silent ? "off" : ""}`} aria-pressed={state.muted} aria-label={label} onClick={voice.toggleMute}>
        <PulseIcon>{silent ? <MicOff size={20} /> : <Mic size={20} />}</PulseIcon>
      </button>
    </ShortcutHint>
    <div className="menu-anchor">
      <WarmTooltip content={t("micAndOutput")} disabled={menuOpen}>
        <button className={`bar-button narrow ${silent ? "off" : ""}`} aria-haspopup="menu" aria-expanded={menuOpen} aria-label={t("chooseMic")}
          onClick={() => { if (!menuOpen) void voice.refreshDevices(); onMenu(); }}><ChevronUp size={16} /></button>
      </WarmTooltip>
      {menuOpen && <GlideMenu className="popover-menu" role="menu" aria-label={t("micAndOutput")}>
        <span className="menu-label">{t("input")}</span>
        <button role="menuitemradio" aria-checked={!state.inputId} disabled={inputLocked} onClick={pick(() => void voice.setInput(""))}><span>{t("systemDefault")}</span>{!state.inputId && <Check size={16} />}</button>
        {inputs.map((device, index) => option(device, index, state.inputId, "micFallback", voice.setInput, inputLocked))}
        {inputMissing && <p className="menu-empty">{t("chosenMicMissing")}</p>}
        <hr />
        <span className="menu-label">{t("output")}</span>
        {sinkSupported ? <>
          <button role="menuitemradio" aria-checked={!state.outputId} disabled={state.deviceBusy} onClick={pick(() => void voice.setOutput(""))}><span>{t("systemDefault")}</span>{!state.outputId && <Check size={16} />}</button>
          {outputs.map((device, index) => option(device, index, state.outputId, "outputFallback", voice.setOutput, state.deviceBusy))}
          {outputMissing && <p className="menu-empty">{t("chosenOutputMissing")}</p>}
        </> : <p className="menu-empty">{t("outputUnsupported")}</p>}
        <hr />
        <button role="menuitem" onClick={pick(onVoiceSettings)}><span className="menu-icon"><Settings2 size={16} /></span>{t("voiceDevices")}</button>
      </GlideMenu>}
    </div>
  </div>;
}

/** Turns off (and back on) the audio we hear from the call. */
export function DeafenButton({ voice, state }: { voice: Voice; state: VoiceState }) {
  const t = useT(workspace);
  const label = state.deafened ? t("undeafen") : t("deafen");
  return <ShortcutHint command="deafen" label={label}>
    <button className={`bar-button ${state.deafened ? "off" : ""}`} aria-pressed={state.deafened} aria-label={label} onClick={voice.toggleDeafen}>
      <PulseIcon>{state.deafened ? <HeadphoneOff size={20} /> : <Headphones size={20} />}</PulseIcon>
    </button>
  </ShortcutHint>;
}

/**
 * How much the bar gives up to fit its width, one step at a time (each step keeps the ones before):
 * search and files go into the account menu, then the device arrows
 * (their choices stay in Configurações → Voz), then a denser bar, then the camera and the screen
 * behind "⋯" in a call, and last the buttons shrink.
 */
const FIT = { full: 0, group: 1, noArrows: 2, dense: 3, more: 4, squeeze: 5 } as const;

/**
 * Whether the bar's buttons go past its edge. Not `scrollWidth`: the row of servers above the bar
 * (absolute, there even while hidden) would count as overflow once it's wider than the bar.
 */
function overflows(bar: HTMLElement) {
  const last = bar.lastElementChild;
  if (!last) return false;
  const edge = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight || "0");
  return last.getBoundingClientRect().right > edge + 1;
}

/**
 * The fewest steps of `FIT` with which the bar fits, from `min` up. Measured again when the room
 * around the bar changes and when `content` (what the bar holds) does.
 */
function useBarFit(ref: RefObject<HTMLElement | null>, min: number, content: string) {
  const [level, setLevel] = useState(min);
  const [room, setRoom] = useState(0);
  // A new measure starts from `min`; until that render lands, the old level's overflow means nothing.
  const restarting = useRef(false);
  useEffect(() => {
    const host = ref.current?.parentElement;
    if (!host || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setRoom(Math.round(entry.contentRect.width)));
    observer.observe(host);
    return () => observer.disconnect();
  }, [ref]);
  useLayoutEffect(() => {
    restarting.current = true;
    setLevel(min);
  }, [min, room, content]);
  useLayoutEffect(() => {
    if (restarting.current) {
      restarting.current = false;
      if (level !== min) return;
    }
    const bar = ref.current;
    if (bar && level < FIT.squeeze && overflows(bar)) setLevel(level + 1);
  });
  return level;
}

/**
 * The row of servers sits centered over the switch; near the edge of the window it slides
 * back in, so a long row never leaves the screen. Measured again when the row or the bar changes.
 */
function useRowInView(row: RefObject<HTMLElement | null>, bar: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const host = row.current?.parentElement;
    if (!host || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      host.style.removeProperty("--row-shift");
      const rect = host.getBoundingClientRect();
      const room = document.documentElement.clientWidth;
      const margin = 8;
      const shift = rect.left < margin ? margin - rect.left : rect.right > room - margin ? room - margin - rect.right : 0;
      if (shift) host.style.setProperty("--row-shift", `${Math.round(shift)}px`);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    if (bar.current) observer.observe(bar.current);
    window.addEventListener("resize", fit);
    return () => { observer.disconnect(); window.removeEventListener("resize", fit); };
  }, [row, bar]);
}

/** Small green headphones on a server's icon: the call is there. */
function CallMark({ children, on }: { children: ReactNode; on: boolean }) {
  return <span className="call-mark-host">{children}{on && <span className="call-mark" aria-hidden="true"><Headphones size={10} /></span>}</span>;
}

/**
 * Floating app bar: server switcher, call controls and global shortcuts.
 * In a call it shows the full controls on the call screen (`call`) and
 * shrinks them into a green chip anywhere else (`away`). Outside a call
 * (`app`) the mic and headphones stay, so the user can mute before joining.
 */
export function AppBar({ user, status = "online", chosenStatus = status, onStatus = () => {}, servers, server, view, voice, voiceState, viewingCall = false, onOpenCall, dmUnread = 0, onSelectServer, onCreateServer, onJoinServer, onManageServers, onLeaveServer, onDms, onVoice, onSettings, onVoiceSettings, onSearch, onFiles, onAskScreen, compact = false }: {
  user: User;
  /**
   * Phone browser: starts with everything grouped (the bar also groups by itself when it runs out
   * of room, see `useBarFit`), and leaves out the screen button where sharing isn't supported.
   */
  compact?: boolean;
  /** The status others see (an idle "online" shows as idle). */
  status?: ChosenStatus;
  /** The status the user picked. */
  chosenStatus?: ChosenStatus;
  onStatus?: (status: ChosenStatus) => void;
  /** Unread messages across all direct conversations. */
  dmUnread?: number;
  servers: Server[];
  server: Server | undefined;
  view: "server" | "dms";
  voice: Voice;
  voiceState: VoiceState;
  /** The call's room is the screen open now. */
  viewingCall?: boolean;
  /** Back to the call's room, from anywhere. */
  onOpenCall?: () => void;
  onSelectServer: (server: Server) => void;
  onCreateServer: () => void;
  onJoinServer: () => void;
  /** Opens the grid with every server ("Gerenciar servidores"). */
  onManageServers?: () => void;
  /** Asks to leave the server open now. */
  onLeaveServer?: () => void;
  onDms: () => void;
  onVoice: () => void;
  onSettings: () => void;
  onVoiceSettings: () => void;
  onSearch: () => void;
  /** Opens the drawer with the user's files in the cloud. */
  onFiles?: () => void;
  /** Asks how to share the screen (the dialog lives in the workspace, for the shortcut too). */
  onAskScreen?: () => void;
}) {
  const t = useT(workspace);
  const [menu, setMenu] = useState<"servers" | "serverActions" | "mic" | "camera" | "more" | "account" | null>(null);
  const rowOpen = menu === "servers" || menu === "serverActions";
  const rowId = useId();
  const rowRef = useRef<HTMLElement>(null);
  const serversKeys = useAriaShortcuts("servers");
  const settingsKeys = useAriaShortcuts("settings");
  const ref = useRef<HTMLElement>(null);
  const inCall = !!voiceState.channel && voiceState.status !== "error";
  const mode = !inCall ? "app" : viewingCall ? "call" : "away";
  const callServerId = inCall ? voiceState.channel?.serverId : undefined;
  const callServerName = servers.find(s => s.id === callServerId)?.name;

  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !ref.current?.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
  }, [menu]);

  const pick = (action: () => void) => () => {
    setMenu(null);
    // A row shown by the keyboard focus hides once a server is picked.
    if (rowRef.current?.parentElement?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    action();
  };
  useRowInView(rowRef, ref);
  // Phone browsers can't share the screen: there the always-dimmed button would only take room.
  const showScreen = voiceState.screenSupported || !compact;
  const level = useBarFit(ref, compact ? FIT.dense : 0, `${mode}:${showScreen}:${!!onFiles}:${dmUnread > 0}`);
  const grouped = level >= FIT.group;
  const moreControls = mode === "call" && level >= FIT.more;
  const fitClasses = [
    level >= FIT.noArrows && styles.noArrows,
    level >= FIT.dense && styles.dense, level >= FIT.squeeze && styles.squeeze,
  ].filter(Boolean).join(" ");
  const cameraButton = <CameraButton voice={voice} state={voiceState} menuOpen={menu === "camera"} onMenu={() => setMenu(menu === "camera" ? null : "camera")} onPicked={() => setMenu(null)} />;
  const screenButton = showScreen && <ScreenButton voice={voice} state={voiceState} onAsk={onAskScreen && (() => { setMenu(null); onAskScreen(); })} />;

  // The buttons share one label, which glides from one to the next.
  return <WarmTooltipGroup><nav ref={ref} className={`${styles.appBar} ${fitClasses}`} data-fit={level} aria-label={t("appBar")}>
    <div className={`${styles.serverDock} ${rowOpen ? styles.open : ""}`}>
      <button className={styles.serverSwitch} aria-expanded={rowOpen} aria-controls={rowId}
        aria-label={t("switchServerCurrent", { server: server?.name || t("noServer") }) + (callServerName ? t("switchServerInCall", { server: callServerName }) : "")}
        title={t("switchServer")} onClick={() => setMenu(rowOpen ? null : "servers")}>
        {server ? <CallMark on={server.id === callServerId}><Avatar name={server.name} src={server.icon} /></CallMark> : <span className="avatar"><Home size={18} /></span>}
        <ChevronUp size={16} className={styles.serverSwitchChevron} />
      </button>
      {/* B · the servers in a row of their own above the bar: under the pointer, with the keyboard or on a click. */}
      <div className={styles.serverRow}>
        <nav ref={rowRef} id={rowId} aria-label={t("yourServers")} className={styles.serverPill}>
          {servers.map(item => {
            const here = item.id === callServerId;
            const current = item.id === server?.id && view === "server";
            return <WarmTooltip key={item.id} content={here && voiceState.channel ? `${item.name} · ${voiceState.channel.name}` : item.name}>
              <button className={styles.serverTile} aria-current={current ? "page" : undefined}
                aria-label={t(here ? "openServerInCall" : "openServer", { name: item.name })} onClick={pick(() => onSelectServer(item))}>
                <CallMark on={here}><Avatar name={item.name} src={item.icon} size="sm" /></CallMark>
              </button>
            </WarmTooltip>;
          })}
          {!servers.length && <span className={styles.serverRowEmpty}>{t("noServers")}</span>}
          <WarmTooltip content={t("serverActions")} disabled={menu === "serverActions"}>
            <button className={styles.serverAdd} aria-haspopup="menu" aria-expanded={menu === "serverActions"} aria-label={t("serverActions")}
              onClick={() => setMenu(menu === "serverActions" ? "servers" : "serverActions")}><Plus size={16} /></button>
          </WarmTooltip>
        </nav>
        {menu === "serverActions" && <GlideMenu className={`popover-menu ${styles.serverActions}`} role="menu" aria-label={t("servers")}>
          {onManageServers && <button role="menuitem" aria-keyshortcuts={serversKeys} onClick={pick(onManageServers)}><span className="menu-icon"><LayoutGrid size={16} /></span>{t("manageServers")}</button>}
          <button role="menuitem" onClick={pick(onCreateServer)}><span className="menu-icon"><Plus size={16} /></span>{t("createServer")}</button>
          <button role="menuitem" onClick={pick(onJoinServer)}><span className="menu-icon"><LogIn size={16} /></span>{t("joinWithInvite")}</button>
          {server && onLeaveServer && <>
            <hr />
            <button role="menuitem" className="danger" onClick={pick(onLeaveServer)}><span className="menu-icon"><DoorOpen size={16} /></span><span>{t("leaveServer", { name: server.name })}</span></button>
          </>}
        </GlideMenu>}
      </div>
    </div>

    {mode === "away" && <>
      <span className={styles.barDivider} />
      <CallChip voice={voice} state={voiceState} serverName={callServerName} onOpen={onOpenCall ?? onVoice} />
    </>}

    {mode === "app" && <>
      <span className={styles.barDivider} />
      <div role="toolbar" aria-label={t("micAndAudio")} className={styles.barGroup}>
        <MicButton voice={voice} state={voiceState} menuOpen={menu === "mic"} onMenu={() => setMenu(menu === "mic" ? null : "mic")} onPicked={() => setMenu(null)} onVoiceSettings={onVoiceSettings} />
        <DeafenButton voice={voice} state={voiceState} />
      </div>
    </>}

    {mode === "call" && <>
      <span className={styles.barDivider} />
      <div role="toolbar" aria-label={t("callControls")} className={styles.barGroup}>
        <MicButton voice={voice} state={voiceState} menuOpen={menu === "mic"} onMenu={() => setMenu(menu === "mic" ? null : "mic")} onPicked={() => setMenu(null)} onVoiceSettings={onVoiceSettings} />
        <DeafenButton voice={voice} state={voiceState} />
        {moreControls
          // No room: the camera and the screen wait behind "⋯", in a row of their own.
          ? <div className="menu-anchor">
            <button className={`bar-button ${menu === "more" ? "current" : ""}`} aria-haspopup="true" aria-expanded={menu === "more"} aria-label={t("moreCallControls")}
              title={t("moreCallControls")} onClick={() => setMenu(menu === "more" ? null : "more")}><MoreHorizontal size={20} /></button>
            {menu === "more" && <div className={styles.moreControls} role="group" aria-label={t("moreCallControls")}>
              {cameraButton}{screenButton}
            </div>}
          </div>
          : <>{cameraButton}{screenButton}</>}
        <WarmTooltip content={t("leaveCall")}>
          <button className={`bar-button danger ${styles.wide}`} aria-label={t("leaveCall")} onClick={voice.hangUp}><PhoneOff size={20} /></button>
        </WarmTooltip>
      </div>
    </>}

    <span className={styles.barDivider} />
    {!grouped && <>
      <ShortcutHint command="search" label={t("searchHint")}>
        <button className="bar-button" aria-haspopup="dialog" aria-label={t("searchButton")} onClick={onSearch}><Search size={20} /></button>
      </ShortcutHint>
      {onFiles && <button className="bar-button" aria-haspopup="dialog" aria-label={t("filesButton")} title={t("filesButtonTitle")} onClick={onFiles}><Cloud size={20} /></button>}
    </>}
    <button className={`bar-button ${view === "dms" ? "current" : ""}`} aria-current={view === "dms" ? "page" : undefined}
      aria-label={dmUnread > 0 ? t("directMessagesUnread", { unread: unreadLabel(dmUnread) }) : t("directMessages")} title={t("directMessages")} onClick={onDms}>
      <MessageCircle size={20} />{dmUnread > 0 && <span className={styles.barBadge}><Badge count={dmUnread} /></span>}
    </button>
    <UpdateButton inCall={inCall} onLeaveCall={voice.hangUp} />
    <span className={styles.barDivider} />
    <div className="menu-anchor">
      <button className={styles.barAvatar} aria-haspopup="menu" aria-expanded={menu === "account"} aria-label={t("accountButton")} title={t("accountButtonTitle", { status: statusLabel(status) })}
        onClick={() => setMenu(menu === "account" ? null : "account")}><Avatar name={user.name} src={user.avatar} still={user.avatarStill} status={status} /></button>
      {menu === "account" && <GlideMenu className="popover-menu align-end" role="menu" aria-label={t("yourAccount")}>
        <span className="menu-label">{t("status")}</span>
        {CHOSEN_STATUSES.map(option => <button key={option.value} role="menuitemradio" aria-checked={option.value === chosenStatus} onClick={pick(() => onStatus(option.value))}>
          <span className="menu-icon"><span className={`presence-dot presence-${option.value}`} /></span>
          <span className="menu-text"><span>{option.label}</span><small>{option.hint}</small></span>
          {option.value === chosenStatus && <Check size={16} />}
        </button>)}
        <hr />
        {/* What left the bar for lack of room. */}
        {grouped && <>
          <button role="menuitem" aria-haspopup="dialog" aria-label={t("searchButton")} onClick={pick(onSearch)}><span className="menu-icon"><Search size={16} /></span>{t("searchMenu")}</button>
          {onFiles && <button role="menuitem" aria-haspopup="dialog" aria-label={t("filesButton")} onClick={pick(onFiles)}><span className="menu-icon"><Cloud size={16} /></span>{t("filesButtonTitle")}</button>}
        </>}
        {level >= FIT.noArrows && <button role="menuitem" onClick={pick(onVoiceSettings)}><span className="menu-icon"><Mic size={16} /></span>{t("voiceDevices")}</button>}
        <button role="menuitem" aria-keyshortcuts={settingsKeys} onClick={pick(onSettings)}><span className="menu-icon"><Settings2 size={16} /></span>{t("settings")}</button>
      </GlideMenu>}
    </div>
  </nav></WarmTooltipGroup>;
}
