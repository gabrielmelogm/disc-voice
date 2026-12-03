import type { CSSProperties } from "react";
import { HeadphoneOff, MicOff } from "lucide-react";
import { useT } from "@/i18n";
import { gameOverlayMessages } from "@/locales/gameOverlay";
import { Avatar, LiveTag } from "@/shared/ui";
import { firstName, type OverlayPerson } from "@/lib/gameOverlay";
import type { GameOverlayPrefs } from "@/lib/gameOverlayPrefs";
import styles from "./GameOverlay.module.css";

/** Colors of the initials, picked by account, so each person keeps theirs. */
const TINTS = ["#f5c84c", "#5fd08a", "#d4f542", "#4aa3ff", "#f28cb1", "#f59e4c", "#a98bf5", "#4fd1c5"];

export function tintOf(userId: string) {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return TINTS[Math.abs(hash) % TINTS.length];
}

/** Who the widget shows: everyone, or only who speaks. */
export function visiblePeople(people: OverlayPerson[], showUsers: GameOverlayPrefs["showUsers"]) {
  return showUsers === "speaking" ? people.filter(person => person.speaking) : people;
}

function PersonAvatar({ person, size }: { person: OverlayPerson; size: "xs" | "sm" | "md" }) {
  return <span className={styles.avatar} style={{ "--tint": tintOf(person.userId) } as CSSProperties}>
    <Avatar
      name={person.name}
      src={person.avatar}
      still={person.avatarStill}
      size={size}
      speaking={person.speaking}
      className={person.silenced ? "is-muted-speaking" : ""}
    />
  </span>;
}

function StatusIcons({ person }: { person: OverlayPerson }) {
  const t = useT(gameOverlayMessages);
  if (person.deafened) return <HeadphoneOff size={14} className={styles.off} role="img" aria-label={t("deafened")} />;
  if (person.muted) return <MicOff size={14} className={styles.off} role="img" aria-label={t("muted")} />;
  return null;
}

/**
 * The voice widget of the overlay, in one of the three layouts of the
 * references: A (`list`), B (`avatars`) and C (`pill`). Also the preview in
 * the settings.
 */
export function VoiceWidget({ people, room, layout, showUsers, avatarSize }: {
  people: OverlayPerson[];
  room: string;
  layout: GameOverlayPrefs["layout"];
  showUsers: GameOverlayPrefs["showUsers"];
  avatarSize: GameOverlayPrefs["avatarSize"];
}) {
  const t = useT(gameOverlayMessages);
  const shown = visiblePeople(people, showUsers);
  const large = avatarSize === "large";
  const name = (person: OverlayPerson) => person.me ? t("you") : person.name;

  if (layout === "pill") {
    return <div className={`${styles.pill} ${large ? styles.large : ""}`} role="list" aria-label={t("widgetLabel")}>
      {shown.map(person =>
        <span key={person.peerId} role="listitem" className={`${styles.pillPerson} ${person.live ? styles.pillLive : ""} ${person.speaking ? styles.speaking : ""} ${person.muted || person.deafened ? styles.quiet : ""}`}>
          <span className={styles.columnAvatar}>
            <PersonAvatar person={person} size={large ? "sm" : "xs"} />
            {person.live && <span className={styles.columnLive}><LiveTag /></span>}
          </span>
          <span className="sr-only">{name(person)}</span>
        </span>)}
      {shown.length > 0 && <span className={styles.divider} aria-hidden="true" />}
      <span className={styles.room}><span className={styles.roomDot} aria-hidden="true" />{room}</span>
    </div>;
  }

  if (shown.length === 0) return null;

  if (layout === "avatars") {
    return <ul className={`${styles.column} ${large ? styles.large : ""}`} aria-label={t("widgetLabel")}>
      {shown.map(person =>
        <li key={person.peerId} className={`${styles.columnPerson} ${person.muted || person.deafened ? styles.quiet : ""}`}>
          <span className={styles.columnAvatar}>
            <PersonAvatar person={person} size={large ? "md" : "sm"} />
            {(person.muted || person.deafened) && <span className={styles.badge}><StatusIcons person={person} /></span>}
            {person.live && <span className={styles.columnLive}><LiveTag /></span>}
          </span>
          {person.speaking
            ? <span className={styles.label}>{person.me ? t("you") : firstName(person.name)}</span>
            : <span className="sr-only">{name(person)}</span>}
        </li>)}
    </ul>;
  }

  return <ul className={`${styles.list} ${large ? styles.large : ""}`} aria-label={t("widgetLabel")}>
    {shown.map(person =>
      <li key={person.peerId} className={`${styles.row} ${person.speaking ? styles.speaking : ""} ${person.muted || person.deafened ? styles.quiet : ""}`}>
        <PersonAvatar person={person} size={large ? "sm" : "xs"} />
        <span className={styles.name}>{name(person)}</span>
        {person.live && <LiveTag />}
        <StatusIcons person={person} />
      </li>)}
  </ul>;
}
