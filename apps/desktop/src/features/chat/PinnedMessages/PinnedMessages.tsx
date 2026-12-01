import { useState } from "react";
import type { Channel, User } from "@noxxie/shared";
import { CornerDownRight, Pin, PinOff, RefreshCw } from "lucide-react";
import type { PinsState } from "@/hooks/usePins";
import { formatDateTime, useT } from "@/i18n";
import { api, message } from "@/lib/api";
import { messageTime } from "@/lib/display";
import { nameColor } from "@/lib/roles";
import { Attachments, MediaViewer, MessageText, type Media } from "@/features/chat/MessageContent";
import { useCan, useServerRoles } from "@/features/servers/ServerRoles";
import { Avatar } from "@/shared/ui";
import { chat } from "@/locales/chat";
import { common } from "@/locales/common";
import styles from "./PinnedMessages.module.css";

/**
 * The "Fixadas" tab: the channel's pinned messages, most recently pinned
 * first. `onJump` opens the conversation at a message.
 */
export function PinnedMessages({ channel, pins, self, onJump }: {
  channel: Channel; pins: PinsState; self?: User; onJump: (messageId: string) => void;
}) {
  const t = useT(chat);
  const { badges } = useServerRoles();
  const mayPin = useCan("pinMessages");
  const mayManage = useCan("manageMessages");
  const canPin = !!self && (!channel.serverId || mayPin || mayManage);
  const [viewing, setViewing] = useState<Media | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  async function unpin(id: string) {
    setBusy(id);
    setNotice("");
    try { pins.apply(await api.pin(channel.id, id, false)); }
    catch (cause) { setNotice(message(cause)); }
    finally { setBusy(null); }
  }

  return <section className={styles.pinned} aria-label={t("pinnedIn", { name: channel.name })}>
    {notice && <div className="chat-error" role="alert">{notice} <button className="link-button" onClick={() => setNotice("")}>{common.t("close")}</button></div>}
    {pins.error && <div className="chat-error" role="alert">{pins.error} <button className="link-button" onClick={pins.retry}>{common.t("retry")}</button></div>}
    <div className={styles.list}>
      {pins.loading && !pins.pins.length ? <p className={styles.status} role="status"><RefreshCw size={16} className="spin" />{t("pinnedLoading")}</p>
        : !pins.pins.length && !pins.error ? <div className={styles.empty}>
          <span className={styles.emptyIcon}><Pin size={26} /></span>
          <h2>{t("pinnedNone")}</h2>
          <p>{t("pinnedHint")}</p>
        </div>
        : <ul className={styles.items}>
          {pins.pins.map(item => <li key={item.id} className={styles.item}>
            <Avatar name={item.author.name} src={item.author.avatar} still={item.author.avatarStill} />
            <div className={styles.body}>
              <div className={styles.meta}>
                <strong style={{ color: nameColor(badges[item.author.id]) }}>{item.author.name}</strong>
                <time dateTime={item.createdAt} title={formatDateTime(item.createdAt)}>{messageTime(item.createdAt)}</time>
              </div>
              {item.content ? <MessageText text={item.content} mentions={item.mentions} selfId={self?.id} />
                : !item.attachments?.length && <p className="muted"><em>{t("noText")}</em></p>}
              {!!item.attachments?.length && <Attachments files={item.attachments} onView={setViewing} />}
            </div>
            <div className={styles.actions}>
              <button type="button" className="icon-button small" aria-label={t("jumpToMessageOf", { name: item.author.name })} title={t("jumpToMessage")}
                onClick={() => onJump(item.id)}><CornerDownRight size={16} /></button>
              {canPin && <button type="button" className="icon-button small" aria-label={t("unpinMessageOf", { name: item.author.name })} title={t("unpin")}
                disabled={busy === item.id} onClick={() => void unpin(item.id)}><PinOff size={16} /></button>}
            </div>
          </li>)}
        </ul>}
    </div>
    {viewing && <MediaViewer media={viewing} onClose={() => setViewing(null)} />}
  </section>;
}
