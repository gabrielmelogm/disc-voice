import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { ChevronDown, ChevronUp, HeadphoneOff, History, MessageSquareText, MicOff, Pencil, Plus, RefreshCw, Settings, ShieldOff, Trash2, UserPlus, Volume2, VolumeOff } from "lucide-react";
import type { Channel, Server, VoiceParticipant } from "@noxxie/shared";
import type { Voice, VoiceState } from "@/lib/voice";
import { useUserMenu } from "@/features/profile/ProfileCard";
import { silencedLabel, useVoiceActions } from "@/features/voice/VoiceChannel";
import { SEPARATOR, useContextMenu, type MenuEntry } from "@/shared/ContextMenu";
import { Avatar, Badge, LiveTag, unreadLabel } from "@/shared/ui";
import styles from "./ChannelSidebar.module.css";

/** Asks before deleting a channel, with its messages, for everyone. */
export function DeleteChannelDialog({ channel, busy, error, onConfirm, onClose }: {
  channel: Channel;
  busy: boolean;
  error: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const what = channel.type === "voice"
    ? `A sala de voz ${channel.name} some para todo mundo, com o chat dela, e quem estiver nela sai da chamada.`
    : `O canal #${channel.name} some para todo mundo, com todas as mensagens.`;
  return <dialog ref={ref} className="action-dialog" aria-labelledby="delete-channel-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><h2 id="delete-channel-title">Excluir canal</h2></div>
    <p className="lede">{what} Não dá para desfazer.</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="dialog-actions">
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancelar</button>
      <button type="button" className="button danger" autoFocus disabled={busy} onClick={onConfirm}><Trash2 size={16} />{busy ? "Excluindo…" : "Excluir"}</button>
    </div>
  </dialog>;
}

/** At most this many faces show on a closed room; the rest is a "+N". */
const ROOM_FACES = 4;

export function ChannelSidebar({ server, channels, channelId, unread = {}, participants, voiceState, calls, selfId, loading, error, onSelect, onJoin, onCreate, onEdit, onDelete, onInvite, onReload, onSettings }: {
  server: Server;
  channels: Channel[];
  channelId: string | null;
  /** Unread messages per text channel. */
  unread?: Record<string, number>;
  participants: Record<string, VoiceParticipant[]>;
  voiceState: VoiceState;
  /** The call, for each person's volume in the rooms' menus. */
  calls?: Voice;
  /** The signed-in user, marked "(você)" in the rooms. */
  selfId?: string;
  loading: boolean;
  error: string;
  onSelect: (channel: Channel) => void;
  onJoin: (channel: Channel) => void;
  /** Absent without Gerenciar canais. */
  onCreate?: (type: Channel["type"]) => void;
  /** Renames a channel (right-click menu); absent without Gerenciar canais. */
  onEdit?: (channel: Channel) => void;
  /** Deletes a channel (right-click menu); absent without Gerenciar canais. */
  onDelete?: (channel: Channel) => void;
  /** Absent without Criar convite. */
  onInvite?: () => void;
  onReload: () => void;
  /** Opens the server settings; only for who manages something there. */
  onSettings?: () => void;
}) {
  const text = channels.filter(item => item.type === "text");
  const voice = channels.filter(item => item.type === "voice");
  // The same volume and moderation entries as in the call's tiles.
  const voiceActions = useVoiceActions(calls, voiceState, voice);
  const connectedId = voiceState.channel && voiceState.status !== "error" ? voiceState.channel.id : null;
  const menu = useContextMenu();
  // Rooms opened to list who is in them, by channel id.
  const [openRooms, setOpenRooms] = useState<Record<string, boolean>>({});
  const openMenu = (event: ReactMouseEvent, item: Channel) => menu.open(event, `Ações de ${item.name}`, [
    onEdit && { label: "Editar canal", icon: Pencil, onSelect: () => onEdit(item) },
    SEPARATOR,
    onDelete && { label: "Excluir canal", icon: Trash2, danger: true, onSelect: () => onDelete(item) },
  ]);

  return <aside className="sidebar" aria-label={`Canais de ${server.name}`}>
    {menu.element}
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
          onContextMenu={event => openMenu(event, item)} title={item.readOnly ? "Importando do Discord…" : undefined}>
          {item.readOnly ? <History size={18} aria-label="Importando do Discord" /> : <MessageSquareText size={18} />}<span>{item.name}</span>
          <Badge count={count} label={unreadLabel(count)} />
        </button>;
      })}
    </nav>

    <div className="section-heading"><span>Salas de voz</span>{onCreate && <button className="icon-button small" aria-label="Criar canal de voz" title="Criar canal de voz" disabled={loading} onClick={() => onCreate("voice")}><Plus size={17} /></button>}</div>
    <nav className={styles.roomList} aria-label="Canais de voz">
      {voice.map(item => {
        const here = connectedId === item.id;
        const people = here ? voiceState.participants : participants[item.id] || [];
        const live = people.some(p => p.screen);
        const open = !!openRooms[item.id] && people.length > 0;
        const listId = `room-people-${item.id}`;
        const toggleLabel = open ? `Recolher ${item.name}` : `Mostrar quem está em ${item.name}`;
        return <section key={item.id} aria-label={item.name} className={`${styles.roomCard} ${here ? styles.isHere : ""} ${channelId === item.id ? "selected" : ""}`}
          onContextMenu={event => openMenu(event, item)}>
          <div className={styles.roomHead}>
            <button className={styles.roomTitle} aria-pressed={channelId === item.id} onClick={() => onSelect(item)}><Volume2 size={17} /><span>{item.name}</span></button>
            {/* In the user's own room the tag moves to the bottom row, beside the faces. */}
            {live && !here && <LiveTag />}
            {people.length > 0 && <button type="button" className={styles.roomToggle} aria-expanded={open} aria-controls={open ? listId : undefined}
              aria-label={toggleLabel} title={toggleLabel} onClick={() => setOpenRooms(current => ({ ...current, [item.id]: !open }))}>
              {people.length}{open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            </button>}
          </div>
          {open ? <>
            <ul id={listId} className={styles.roomPeople} aria-label={`Pessoas em ${item.name}`}>
              {people.map(p => <RoomPerson key={p.peerId} person={p} room={item.name} self={p.user.id === selfId} speaking={voiceState.speaking.includes(p.peerId)}
                localMuted={p.user.id !== selfId && !!voiceState.voiceVolumes[p.user.id]?.muted} actions={voiceActions.actionsFor(p, item, p.user.id === selfId)} />)}
            </ul>
            {!here && <button type="button" className={`button small full ${styles.roomJoin}`} aria-label={`Entrar em ${item.name}`} onClick={() => onJoin(item)}>Entrar na sala</button>}
          </> : <div className={styles.roomMeta}>
            {people.length > 0 && <span className="avatar-stack" aria-label={people.map(p => p.user.name).join(", ")}>
              {people.slice(0, ROOM_FACES).map(p => {
                const speaking = voiceState.speaking.includes(p.peerId);
                // Speaking while we silenced them: the ring blinks red instead of green.
                const blink = speaking && p.user.id !== selfId && !!voiceState.voiceVolumes[p.user.id]?.muted;
                return <Avatar key={p.peerId} name={p.user.name} src={p.user.avatar} still={p.user.avatarStill} size="xs" speaking={speaking} className={blink ? "is-muted-speaking" : ""} />;
              })}
              {people.length > ROOM_FACES && <span className={`avatar avatar-xs ${styles.moreFaces}`} aria-hidden="true">+{people.length - ROOM_FACES}</span>}
            </span>}
            <span className={styles.roomCount}>{people.length ? "" : "Ninguém por aqui"}</span>
            {!here && <button className="link-button" aria-label={`Entrar em ${item.name}`} onClick={() => onJoin(item)}>Entrar</button>}
            {live && here && <LiveTag />}
          </div>}
        </section>;
      })}
    </nav>
    {voiceActions.element}
  </aside>;
}

/** Someone in a room: a click (or right-click) opens their menu, which can call them into the user's room. */
function RoomPerson({ person, room, self, speaking, localMuted = false, actions = [] }: {
  person: VoiceParticipant; room: string; self: boolean; speaking: boolean;
  /** We silenced this person's voice for us. */
  localMuted?: boolean;
  /** Volume and moderation entries, as in the call's tiles. */
  actions?: MenuEntry[];
}) {
  const menu = useUserMenu();
  const { user } = person;
  const silenced = silencedLabel(person, localMuted);
  const state = [
    speaking && "falando", person.screen && "compartilhando a tela", person.deafened ? "áudio desligado" : !person.serverMuted && person.muted && "microfone desligado",
    silenced?.toLowerCase(),
  ].filter(Boolean).join(", ");
  const open = (event: ReactMouseEvent) => menu.open(event, user, { where: `Em ${room}`, actions });
  return <li>
    <button type="button" className={styles.roomPerson} aria-haspopup="menu" aria-label={`${user.name}${self ? " (você)" : ""}${state ? `, ${state}` : ""}. Abrir opções`}
      onClick={open} onContextMenu={open}>
      <Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="sm" speaking={speaking} className={speaking && localMuted ? "is-muted-speaking" : ""} />
      <span className={styles.personName}>{user.name}{self && " (você)"}</span>
      {person.screen && <LiveTag />}
      {person.serverMuted
        ? <ShieldOff size={16} className={styles.personOff} aria-hidden="true" />
        : (person.muted || person.deafened) && <MicOff size={16} className={styles.personOff} aria-hidden="true" />}
      {person.deafened && <HeadphoneOff size={16} className={styles.personOff} aria-hidden="true" />}
      {localMuted && <VolumeOff size={16} className={styles.personOff} aria-hidden="true" />}
    </button>
    {menu.element}
  </li>;
}
