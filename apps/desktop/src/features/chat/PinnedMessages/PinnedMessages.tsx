import { useState } from "react";
import type { Channel, User } from "@disc-voice/shared";
import { CornerDownRight, Pin, PinOff, RefreshCw } from "lucide-react";
import type { PinsState } from "@/hooks/usePins";
import { api, message } from "@/lib/api";
import { messageTime } from "@/lib/display";
import { nameColor } from "@/lib/roles";
import { Attachments, MediaViewer, MessageText, type Media } from "@/features/chat/MessageContent";
import { useCan, useServerRoles } from "@/features/servers/ServerRoles";
import { Avatar } from "@/shared/ui";
import styles from "./PinnedMessages.module.css";

/**
 * The "Fixadas" tab: the channel's pinned messages, most recently pinned
 * first. `onJump` opens the conversation at a message.
 */
export function PinnedMessages({ channel, pins, self, onJump }: {
  channel: Channel; pins: PinsState; self?: User; onJump: (messageId: string) => void;
}) {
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

  return <section className={styles.pinned} aria-label={`Mensagens fixadas em ${channel.name}`}>
    {notice && <div className="chat-error" role="alert">{notice} <button className="link-button" onClick={() => setNotice("")}>Fechar</button></div>}
    {pins.error && <div className="chat-error" role="alert">{pins.error} <button className="link-button" onClick={pins.retry}>Tentar novamente</button></div>}
    <div className={styles.list}>
      {pins.loading && !pins.pins.length ? <p className={styles.status} role="status"><RefreshCw size={16} className="spin" />Carregando mensagens fixadas…</p>
        : !pins.pins.length && !pins.error ? <div className={styles.empty}>
          <span className={styles.emptyIcon}><Pin size={26} /></span>
          <h2>Nenhuma mensagem fixada</h2>
          <p>Clique com o botão direito em uma mensagem e escolha “Fixar mensagem” para guardá-la aqui.</p>
        </div>
        : <ul className={styles.items}>
          {pins.pins.map(item => <li key={item.id} className={styles.item}>
            <Avatar name={item.author.name} src={item.author.avatar} still={item.author.avatarStill} />
            <div className={styles.body}>
              <div className={styles.meta}>
                <strong style={{ color: nameColor(badges[item.author.id]) }}>{item.author.name}</strong>
                <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString("pt-BR")}>{messageTime(item.createdAt)}</time>
              </div>
              {item.content ? <MessageText text={item.content} mentions={item.mentions} selfId={self?.id} />
                : !item.attachments?.length && <p className="muted"><em>Mensagem sem texto</em></p>}
              {!!item.attachments?.length && <Attachments files={item.attachments} onView={setViewing} />}
            </div>
            <div className={styles.actions}>
              <button type="button" className="icon-button small" aria-label={`Ir para a mensagem de ${item.author.name}`} title="Ir para a mensagem"
                onClick={() => onJump(item.id)}><CornerDownRight size={16} /></button>
              {canPin && <button type="button" className="icon-button small" aria-label={`Desafixar mensagem de ${item.author.name}`} title="Desafixar"
                disabled={busy === item.id} onClick={() => void unpin(item.id)}><PinOff size={16} /></button>}
            </div>
          </li>)}
        </ul>}
    </div>
    {viewing && <MediaViewer media={viewing} onClose={() => setViewing(null)} />}
  </section>;
}
