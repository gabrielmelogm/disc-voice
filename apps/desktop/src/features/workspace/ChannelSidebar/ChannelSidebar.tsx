import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { ChevronDown, ChevronUp, HeadphoneOff, History, MessageSquareText, MicOff, Pencil, Plus, RefreshCw, Settings, ShieldOff, Trash2, UserPlus, Volume2, VolumeOff } from "lucide-react";
import type { Channel, Server, VoiceParticipant } from "@noxxie/shared";
import type { SpeakingSource, Voice, VoiceState } from "@/lib/voice";
import { useSpeaking } from "@/hooks/useVoice";
import { useUserMenu } from "@/features/profile/ProfileCard";
import { silencedLabel, useVoiceActions } from "@/features/voice/VoiceChannel";
import { SEPARATOR, useContextMenu, type MenuEntry } from "@/shared/ContextMenu";
import { Avatar, Badge, LiveTag, unreadLabel } from "@/shared/ui";
import { lower, useT } from "@/i18n";
import { common } from "@/locales/common";
import { workspace } from "@/locales/workspace";
import styles from "./ChannelSidebar.module.css";

/** Asks before deleting a channel, with its messages, for everyone. */
export function DeleteChannelDialog({ channel, busy, error, onConfirm, onClose }: {
  channel: Channel;
  busy: boolean;
  error: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = useT(workspace);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const what = channel.type === "voice"
    ? t("deleteVoiceChannelText", { name: channel.name })
    : t("deleteTextChannelText", { name: channel.name });
  return <dialog ref={ref} className="action-dialog" aria-labelledby="delete-channel-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><h2 id="delete-channel-title">{t("deleteChannel")}</h2></div>
    <p className="lede">{what}</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="dialog-actions">
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>{tc("cancel")}</button>
      <button type="button" className="button danger" autoFocus disabled={busy} onClick={onConfirm}><Trash2 size={16} />{busy ? t("deleting") : tc("delete")}</button>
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
  const t = useT(workspace);
  const tc = useT(common);
  const text = channels.filter(item => item.type === "text");
  const voice = channels.filter(item => item.type === "voice");
  // The same volume and moderation entries as in the call's tiles.
  const voiceActions = useVoiceActions(calls, voiceState, voice);
  const connectedId = voiceState.channel && voiceState.status !== "error" ? voiceState.channel.id : null;
  const menu = useContextMenu();
  // Rooms opened to list who is in them, by channel id.
  const [openRooms, setOpenRooms] = useState<Record<string, boolean>>({});
  const openMenu = (event: ReactMouseEvent, item: Channel) => menu.open(event, t("channelActions", { name: item.name }), [
    onEdit && { label: t("editChannel"), icon: Pencil, onSelect: () => onEdit(item) },
    SEPARATOR,
    onDelete && { label: t("deleteChannel"), icon: Trash2, danger: true, onSelect: () => onDelete(item) },
  ]);

  return <aside className="sidebar" aria-label={t("serverChannels", { name: server.name })}>
    {menu.element}
    <div className="sidebar-title"><h2 title={server.name}>{server.name}</h2>
      {onSettings && <button className="icon-button small" aria-label={t("serverSettings")} title={t("serverSettings")} onClick={onSettings}><Settings size={17} /></button>}</div>
    {server.description && <p className={styles.serverDescription}>{server.description}</p>}
    {onInvite && <button className="button soft full" onClick={onInvite}><UserPlus size={16} />{t("invitePeople")}</button>}
    {loading && <p className="sidebar-status" role="status">{t("loadingChannels")}</p>}
    {error && <div className="sidebar-status"><p role="alert">{error}</p><button className="link-button" onClick={onReload}><RefreshCw size={13} />{tc("retry")}</button></div>}
    {!loading && !error && channels.length === 0 && <p className="sidebar-status">{onCreate ? t("createFirstChannelHint") : t("noChannelsYet")}</p>}

    <div className="section-heading"><span>{t("conversations")}</span>{onCreate && <button className="icon-button small" aria-label={t("createTextChannel")} title={t("createTextChannel")} disabled={loading} onClick={() => onCreate("text")}><Plus size={17} /></button>}</div>
    <nav className="channel-list" aria-label={t("textChannels")}>
      {text.map(item => {
        const selected = channelId === item.id;
        // The open channel is being read: no badge there.
        const count = selected ? 0 : unread[item.id] || 0;
        return <button key={item.id} className={`channel-item ${selected ? "selected" : ""} ${count ? "unread" : ""}`} aria-pressed={selected} onClick={() => onSelect(item)}
          onContextMenu={event => openMenu(event, item)} title={item.readOnly ? t("importingFromDiscord") : undefined}>
          {item.readOnly ? <History size={18} aria-label={t("importingFromDiscordIcon")} /> : <MessageSquareText size={18} />}<span>{item.name}</span>
          <Badge count={count} label={unreadLabel(count)} />
        </button>;
      })}
    </nav>

    <div className="section-heading"><span>{t("voiceRooms")}</span>{onCreate && <button className="icon-button small" aria-label={t("createVoiceChannel")} title={t("createVoiceChannel")} disabled={loading} onClick={() => onCreate("voice")}><Plus size={17} /></button>}</div>
    <nav className={styles.roomList} aria-label={t("voiceChannels")}>
      {voice.map(item => {
        const here = connectedId === item.id;
        const people = here ? voiceState.participants : participants[item.id] || [];
        const live = people.some(p => p.screen);
        const open = !!openRooms[item.id] && people.length > 0;
        const listId = `room-people-${item.id}`;
        const toggleLabel = open ? t("collapseRoom", { name: item.name }) : t("showRoomPeople", { name: item.name });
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
            <ul id={listId} className={styles.roomPeople} aria-label={t("roomPeople", { name: item.name })}>
              {people.map(p => <RoomPerson key={p.peerId} person={p} room={item.name} self={p.user.id === selfId} speakers={calls}
                localMuted={p.user.id !== selfId && !!voiceState.voiceVolumes[p.user.id]?.muted} actions={voiceActions.actionsFor(p, item, p.user.id === selfId)} />)}
            </ul>
            {!here && <button type="button" className={`button small full ${styles.roomJoin}`} aria-label={t("joinRoomNamed", { name: item.name })} onClick={() => onJoin(item)}>{t("joinRoom")}</button>}
          </> : <div className={styles.roomMeta}>
            {people.length > 0 && <span className="avatar-stack" aria-label={people.map(p => p.user.name).join(", ")}>
              {people.slice(0, ROOM_FACES).map(p => <RoomFace key={p.peerId} person={p} speakers={calls}
                localMuted={p.user.id !== selfId && !!voiceState.voiceVolumes[p.user.id]?.muted} />)}
              {people.length > ROOM_FACES && <span className={`avatar avatar-xs ${styles.moreFaces}`} aria-hidden="true">+{people.length - ROOM_FACES}</span>}
            </span>}
            <span className={styles.roomCount}>{people.length ? "" : t("nobodyHere")}</span>
            {!here && <button className="link-button" aria-label={t("joinRoomNamed", { name: item.name })} onClick={() => onJoin(item)}>{t("join")}</button>}
            {live && here && <LiveTag />}
          </div>}
        </section>;
      })}
    </nav>
    {voiceActions.element}
  </aside>;
}

/** Someone in a room: a click (or right-click) opens their menu, which can call them into the user's room. */
/** A face in a closed room's stack, with its speaking ring. */
function RoomFace({ person, speakers, localMuted }: { person: VoiceParticipant; speakers?: SpeakingSource; localMuted: boolean }) {
  const speaking = useSpeaking(speakers, person.peerId);
  const { user } = person;
  // Speaking while we silenced them: the ring blinks red instead of green.
  return <Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="xs" speaking={speaking} className={speaking && localMuted ? "is-muted-speaking" : ""} />;
}

function RoomPerson({ person, room, self, speakers, localMuted = false, actions = [] }: {
  person: VoiceParticipant; room: string; self: boolean;
  /** Who speaks in our call. */
  speakers?: SpeakingSource;
  /** We silenced this person's voice for us. */
  localMuted?: boolean;
  /** Volume and moderation entries, as in the call's tiles. */
  actions?: MenuEntry[];
}) {
  const t = useT(workspace);
  const menu = useUserMenu();
  const speaking = useSpeaking(speakers, person.peerId);
  const { user } = person;
  const silenced = silencedLabel(person, localMuted);
  const state = [
    speaking && t("personSpeaking"), person.screen && t("personSharingScreen"), person.deafened ? t("personAudioOff") : !person.serverMuted && person.muted && t("personMicOff"),
    silenced && lower(silenced),
  ].filter(Boolean).join(", ");
  const open = (event: ReactMouseEvent) => menu.open(event, user, { where: t("inRoom", { room }), actions });
  return <li>
    <button type="button" className={styles.roomPerson} aria-haspopup="menu" aria-label={t("personOptions", { person: `${user.name}${self ? t("you") : ""}${state ? `, ${state}` : ""}` })}
      onClick={open} onContextMenu={open}>
      <Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="sm" speaking={speaking} className={speaking && localMuted ? "is-muted-speaking" : ""} />
      <span className={styles.personName}>{user.name}{self && t("you")}</span>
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
