import { PhoneIncoming, PhoneOff, Volume2 } from "lucide-react";
import type { IncomingRing, RingNotice } from "@/hooks/useVoiceRings";
import { useT } from "@/i18n";
import { voice } from "@/locales/voice";
import { Avatar } from "@/shared/ui";
import styles from "./IncomingCall.module.css";

/** The calls ringing for the user, each with "Entrar" and "Recusar". */
export function IncomingCall({ rings, onAccept, onDecline }: {
  rings: IncomingRing[];
  onAccept: (ring: IncomingRing) => void;
  onDecline: (ring: IncomingRing) => void;
}) {
  const t = useT(voice);
  // Announced, not focused: a call arriving while typing must not take the keys.
  // The live region stays mounted so screen readers notice what enters it.
  return <div className={styles.stack} aria-live="assertive">
    {rings.map(ring => {
      const id = `ring-${ring.caller.id}`;
      return <section key={ring.caller.id} className={styles.card} role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-where`}>
        <span className={styles.avatar}><Avatar name={ring.caller.name} src={ring.caller.avatar} still={ring.caller.avatarStill} size="md" speaking /></span>
        <div className={styles.text}>
          <strong id={`${id}-title`}>{t("callingYou", { name: ring.caller.name })}</strong>
          <span id={`${id}-where`}><Volume2 size={13} aria-hidden="true" />{ring.channelName} · {ring.serverName}</span>
        </div>
        <div className={styles.actions}>
          <button type="button" className="button danger-soft small" onClick={() => onDecline(ring)}><PhoneOff size={15} />{t("decline")}</button>
          <button type="button" className="button primary small" onClick={() => onAccept(ring)}><PhoneIncoming size={15} />{t("join")}</button>
        </div>
      </section>;
    })}
  </div>;
}

/** What happened to a call the user made: ringing, declined, unanswered or refused. */
export function RingNoticeToast({ notice }: { notice: RingNotice | null }) {
  if (!notice) return null;
  return <p className={`${styles.notice} ${notice.error ? styles.error : ""}`} role={notice.error ? "alert" : "status"}>
    {!notice.error && <span className={styles.dot} aria-hidden="true" />}{notice.text}
  </p>;
}
