import { History, MessageSquareText, Plus, RefreshCw, Settings, UserPlus, Volume2 } from "lucide-react";
import type { Channel, Server, VoiceParticipant } from "@disc-voice/shared";
import type { VoiceState } from "@/lib/voice";
import { CallBanner } from "@/features/voice/CallNav";
import { Avatar, Badge, LiveTag, unreadLabel } from "@/shared/ui";
import styles from "./ChannelSidebar.module.css";

export function ChannelSidebar({ server, channels, channelId, unread = {}, participants, voiceState, callServerName, viewingCall = false, onOpenCall, loading, error, onSelect, onJoin, onCreate, onInvite, onReload, onSettings }: {
  server: Server;
  channels: Channel[];
  channelId: string | null;
  /** Unread messages per text channel. */
  unread?: Record<string, number>;
  participants: Record<string, VoiceParticipant[]>;
  voiceState: VoiceState;
  /** Name of the server the call is on, for the banner when it is another one. */
  callServerName?: string;
  /** The call's room is the screen open now. */
  viewingCall?: boolean;
  /** Back to the call's room (on this server or another). */
  onOpenCall?: () => void;
  loading: boolean;
  error: string;
  onSelect: (channel: Channel) => void;
  onJoin: (channel: Channel) => void;
  /** Absent without Gerenciar canais. */
  onCreate?: (type: Channel["type"]) => void;
  /** Absent without Criar convite. */
  onInvite?: () => void;
  onReload: () => void;
  /** Opens the server settings; only for who manages something there. */
  onSettings?: () => void;
}) {
  const text = channels.filter(item => item.type === "text");
  const voice = channels.filter(item => item.type === "voice");
  const connectedId = voiceState.channel && voiceState.status !== "error" ? voiceState.channel.id : null;
  const callElsewhere = !!connectedId && voiceState.channel?.serverId !== server.id;

  return <aside className="sidebar" aria-label={`Canais de ${server.name}`}>
    {callElsewhere && voiceState.channel && onOpenCall && <CallBanner room={voiceState.channel.name} serverName={callServerName} onOpen={onOpenCall} />}
    <div className="sidebar-title"><h2 title={server.name}>{server.name}</h2>
      {onSettings && <button className="icon-button small" aria-label="Configurações do servidor" title="Configurações do servidor" onClick={onSettings}><Settings size={17} /></button>}</div>
    {server.description && <p className={styles.serverDescription}>{server.description}</p>}
    {onInvite && <button className="button soft full" onClick={onInvite}><UserPlus size={16} />Convidar pessoas</button>}
    {loading && <p className="sidebar-status" role="status">Carregando canais…</p>}
    {error && <div className="sidebar-status"><p role="alert">{error}</p><button className="link-button" onClick={onReload}><RefreshCw size={13} />Tentar novamente</button></div>}
    {!loading && !error && channels.length === 0 && <p className="sidebar-status">{onCreate ? "Crie o primeiro canal." : "Nenhum canal por aqui ainda."}</p>}

    <div className="section-heading"><span>Conversas</span>{onCreate && <button className="icon-button small" aria-label="Criar canal de texto" title="Criar canal de texto" disabled={loading} onClick={() => onCreate("text")}><Plus size={17} /></button>}</div>
    <nav className="channel-list" aria-label="Canais de texto">
      {text.map(item => {
        const selected = channelId === item.id;
        // The open channel is being read: no badge there.
        const count = selected ? 0 : unread[item.id] || 0;
        return <button key={item.id} className={`channel-item ${selected ? "selected" : ""} ${count ? "unread" : ""}`} aria-pressed={selected} onClick={() => onSelect(item)}
          title={item.readOnly ? "Importando do Discord…" : undefined}>
          {item.readOnly ? <History size={18} aria-label="Importando do Discord" /> : <MessageSquareText size={18} />}<span>{item.name}</span>
          <Badge count={count} label={unreadLabel(count)} />
        </button>;
      })}
    </nav>

    <div className="section-heading"><span>Salas de voz</span>{onCreate && <button className="icon-button small" aria-label="Criar canal de voz" title="Criar canal de voz" disabled={loading} onClick={() => onCreate("voice")}><Plus size={17} /></button>}</div>
    <nav className={styles.roomList} aria-label="Canais de voz">
      {voice.map(item => {
        const people = connectedId === item.id ? voiceState.participants : participants[item.id] || [];
        const here = connectedId === item.id;
        return <div key={item.id} className={`${styles.roomCard} ${here ? styles.isHere : ""} ${channelId === item.id ? "selected" : ""}`}>
          <button className={styles.roomTitle} aria-pressed={channelId === item.id} onClick={() => onSelect(item)}><Volume2 size={17} /><span>{item.name}</span>{people.some(p => p.screen) && <LiveTag />}</button>
          <div className={styles.roomMeta}>
            {people.length > 0 ? <span className="avatar-stack" aria-label={people.map(p => p.user.name).join(", ")}>
              {people.slice(0, 4).map(p => <Avatar key={p.peerId} name={p.user.name} src={p.user.avatar} still={p.user.avatarStill} size="xs" speaking={voiceState.speaking.includes(p.peerId)} />)}
            </span> : null}
            <span className={styles.roomCount}>{here ? `${people.length} na sala, com você` : people.length ? `${people.length} na sala` : "Ninguém por aqui"}</span>
            {here && viewingCall ? <span className={styles.roomHere}>Você está aqui</span>
              : here ? <button className={`link-button ${styles.roomBack}`} aria-label={`Em chamada em ${item.name}. Voltar para a chamada`} onClick={() => (onOpenCall ? onOpenCall() : onSelect(item))}>Em chamada · voltar</button>
              : <button className="link-button" aria-label={`Entrar em ${item.name}`} onClick={() => onJoin(item)}>Entrar</button>}
          </div>
        </div>;
      })}
    </nav>
  </aside>;
}
