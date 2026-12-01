import { useEffect, useState } from "react";
import { ChevronRight, HeadphoneOff, Headphones, Mic, MicOff, PhoneOff } from "lucide-react";
import { useT } from "@/i18n";
import type { Voice, VoiceState } from "@/lib/voice";
import { voice as messages } from "@/locales/voice";
import styles from "./CallNav.module.css";

/** "4:05", or "1:02:09" past an hour. */
export function formatElapsed(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/** Time since `since`, updated every second; empty without a call. */
export function useElapsed(since: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? "" : formatElapsed(now - since);
}

/**
 * The call bar shrunk into a green chip while the user browses elsewhere: a
 * way back to the call and, behind the arrow, mute, turn off the sound and leave.
 */
export function CallChip({ voice, state, serverName, onOpen }: {
  voice: Voice; state: VoiceState; serverName?: string; onOpen: () => void;
}) {
  const t = useT(messages);
  const [open, setOpen] = useState(false);
  const elapsed = useElapsed(state.since);
  if (!state.channel) return null;
  const room = state.channel.name;
  const silent = state.muted || state.deafened;
  const caption = state.deafened ? t("soundDisabled") : silent ? t("micOff") : [serverName, elapsed].filter(Boolean).join(" · ");
  const micLabel = state.muted ? t("unmuteMic") : t("muteMic");
  const soundLabel = state.deafened ? t("undeafen") : t("deafen");
  const toggleLabel = open ? t("collapseControls") : t("showControls");
  return <div role="group" aria-label={t("inCall")} className={styles.callChip}>
    <button className={styles.callChipMain} aria-label={serverName ? t("backToCallInServer", { room, server: serverName }) : t("backToCallIn", { room })} title={t("backToCall")} onClick={onOpen}>
      <span className={styles.callChipIcon} aria-hidden="true"><Headphones size={16} /></span>
      <span className={styles.callChipText}>
        <strong>{room}</strong>
        <span className={silent ? styles.isMuted : undefined}>{caption}</span>
      </span>
    </button>
    {/* Always there, so it can grow out of (and shrink back into) the arrow. */}
    <div id="call-quick-controls" className={`${styles.callChipControls} ${open ? styles.open : ""}`} inert={!open} aria-hidden={!open}>
      <button className={`${styles.chipButton} ${silent ? "off" : ""}`} aria-pressed={state.muted} aria-label={micLabel} title={micLabel} onClick={voice.toggleMute}>
        {silent ? <MicOff size={16} /> : <Mic size={16} />}
      </button>
      <button className={`${styles.chipButton} ${state.deafened ? "off" : ""}`} aria-pressed={state.deafened} aria-label={soundLabel} title={soundLabel} onClick={voice.toggleDeafen}>
        {state.deafened ? <HeadphoneOff size={16} /> : <Headphones size={16} />}
      </button>
      <button className={`${styles.chipButton} danger`} aria-label={t("leaveCall")} title={t("leaveCall")} onClick={voice.hangUp}><PhoneOff size={16} /></button>
    </div>
    <button className={`${styles.chipButton} ${styles.toggle} ${open ? styles.open : ""}`} aria-expanded={open} aria-controls="call-quick-controls" aria-label={toggleLabel} title={toggleLabel} onClick={() => setOpen(!open)}>
      <ChevronRight size={16} />
    </button>
  </div>;
}
