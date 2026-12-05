import { useEffect, useState } from "react";
import { ChevronRight, Headphones } from "lucide-react";
import { useT } from "@/i18n";
import type { VoiceState } from "@/lib/voice";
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
 * A green strip on top of the app bar while the user is in a call but browsing elsewhere:
 * the room, its server and how long it has been. A click goes back to the room.
 */
export function CallBanner({ state, serverName, onOpen, className = "" }: {
  state: VoiceState; serverName?: string; onOpen: () => void; className?: string;
}) {
  const t = useT(messages);
  const elapsed = useElapsed(state.since);
  if (!state.channel) return null;
  const room = state.channel.name;
  return <button className={`${styles.callBanner} ${className}`} aria-label={serverName ? t("backToCallInServer", { room, server: serverName }) : t("backToCallIn", { room })}
    title={t("backToCall")} onClick={onOpen}>
    <Headphones size={14} aria-hidden="true" />
    <strong>{room}</strong>
    <span>{[serverName, elapsed].filter(Boolean).join(" · ")}</span>
    <ChevronRight size={14} aria-hidden="true" />
  </button>;
}
