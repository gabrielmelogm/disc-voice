import { Maximize2, Mic, MicOff, PhoneOff } from "lucide-react";
import { useT } from "@/i18n";
import { exitPip } from "@/lib/pip";
import { voice as messages } from "@/locales/voice";
import type { ScreenFeed, Voice, VoiceState } from "@/lib/voice";
import { NativeFramePreview } from "@/features/voice/NativeFramePreview";
import { StreamVideo } from "@/features/voice/VoiceChannel";
import styles from "./PipView.module.css";

const ignoreFrameError = () => {};

/**
 * The floating window of picture-in-picture: someone's shared screen over
 * the whole (small, always on top) window, with the call's basic controls.
 * Dragging anywhere on the picture moves the window.
 */
export function PipView({ voice, state, screen }: {
  voice: Voice; state: VoiceState; screen: { peerId: string; feed: ScreenFeed };
}) {
  const t = useT(messages);
  const name = state.participants.find(p => p.peerId === screen.peerId)?.user.name ?? t("someone");
  const label = t("screenOf", { name });
  const muted = state.muted || state.deafened;
  return <section className={styles.pipView} aria-label={t("pipLabel")}>
    <div className={styles.pipScreen} data-tauri-drag-region>
      {"pull" in screen.feed
        ? <NativeFramePreview active pull={screen.feed.pull} label={label} onError={ignoreFrameError} />
        : <StreamVideo stream={screen.feed} label={label} />}
    </div>
    <p className={styles.pipLabel} data-tauri-drag-region>{label}</p>
    <div className={styles.pipControls} role="toolbar" aria-label={t("callControls")}>
      <button className={`bar-button ${muted ? "off" : ""}`} aria-pressed={state.muted}
        aria-label={state.muted ? t("unmuteMic") : t("muteMic")} title={state.muted ? t("unmuteMic") : t("muteMic")}
        onClick={voice.toggleMute}>{muted ? <MicOff size={18} /> : <Mic size={18} />}</button>
      <button className="bar-button danger" aria-label={t("leaveCall")} title={t("leaveCall")} onClick={voice.hangUp}><PhoneOff size={18} /></button>
      <button className="bar-button" aria-label={t("backToApp")} title={t("backToApp")} onClick={exitPip}><Maximize2 size={18} /></button>
    </div>
  </section>;
}
