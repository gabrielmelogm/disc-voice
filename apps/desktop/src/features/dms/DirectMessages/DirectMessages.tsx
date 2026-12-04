import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "@/hooks/useStableCallback";
import { Clock, MessageCircle, Plus, RefreshCw, Search, UserCheck, UserPlus, Users, X } from "lucide-react";
import type { DirectConversation, Friendship, PresenceStatus, ReadState, Server, User, UserProfile } from "@noxxie/shared";
import { formatDate, lower, useT } from "@/i18n";
import { api, message } from "@/lib/api";
import { mentionText } from "@/lib/mentions";
import type { Realtime } from "@/lib/realtime";
import { common } from "@/locales/common";
import { dms } from "@/locales/dms";
import { bannerColor } from "@/features/profile/ProfileCard";
import { RoleBadges } from "@/features/servers/ServerRoles";
import { TextChannel } from "@/features/chat/TextChannel";
import { Avatar, Badge, unreadLabel } from "@/shared/ui";
import styles from "./DirectMessages.module.css";

/** One line about the newest message: "Você: Oi!", or "Anexo" for files only. */
export function previewText(conversation: DirectConversation, selfId: string) {
  const last = conversation.lastMessage;
  if (!last) return dms.t("noMessagesYet");
  // Only the two people of the conversation can be mentioned in it.
  const text = mentionText(last.content, [conversation.user, { id: selfId, name: dms.t("mentionYou") }]).replace(/\s+/g, " ").trim() || dms.t("attachment");
  return last.authorId === selfId ? dms.t("youSaid", { text }) : text;
}

/** The list of conversations, next to the open one. */
export function DirectMessagesSidebar({ conversations, selectedId, selfId, unread, presence = {}, friendsOpen = false, requests = 0, loading, error, onSelect, onFriends, onNew, onRetry }: {
  conversations: DirectConversation[];
  selectedId: string | null;
  selfId: string;
  /** Unread messages per conversation channel. */
  unread: Record<string, number>;
  /** Presence of friends, by user id. */
  presence?: Record<string, PresenceStatus>;
  /** The friends page is open. */
  friendsOpen?: boolean;
  /** Friend requests waiting for an answer. */
  requests?: number;
  loading: boolean;
  error: string;
  onSelect: (conversation: DirectConversation) => void;
  onFriends: () => void;
  onNew: () => void;
  onRetry: () => void;
}) {
  const t = useT(dms);
  const tc = useT(common);
  const [filter, setFilter] = useState("");
  const query = lower(filter.trim());
  const shown = query ? conversations.filter(c => lower(c.user.name).includes(query)) : conversations;
  return <aside className="sidebar" aria-label={t("directMessages")}>
    <div className="search-field"><Search size={16} /><label className="sr-only" htmlFor="dm-search">{t("findConversation")}</label>
      <input id="dm-search" className="search-input" placeholder={t("findConversation")} value={filter} onChange={event => setFilter(event.target.value)} /></div>
    <button className={`channel-item ${friendsOpen ? "selected" : ""} ${requests ? "unread" : ""}`} aria-pressed={friendsOpen} onClick={onFriends}
      aria-label={requests ? t("friendsWithRequests", { count: requests }) : t("friends")}>
      <Users size={18} /><span>{t("friends")}</span><Badge count={requests} />
    </button>
    <div className="section-heading"><span>{t("directMessages")}</span><button className="icon-button small" aria-label={t("newDirectMessage")} title={t("newDirectMessage")} onClick={onNew}><Plus size={17} /></button></div>
    {loading && !conversations.length && <p className="sidebar-status" role="status">{t("loadingConversations")}</p>}
    {error && <div className="sidebar-status"><p role="alert">{error}</p><button className="link-button" onClick={onRetry}><RefreshCw size={13} />{tc("retry")}</button></div>}
    {!loading && !error && !conversations.length && <p className="sidebar-status">{t("conversationsEmpty")}</p>}
    {query && conversations.length > 0 && !shown.length && <p className="sidebar-status">{t("noConversationMatch", { query: filter.trim() })}</p>}
    <nav className="channel-list" aria-label={t("conversations")}>
      {shown.map(conversation => {
        const selected = conversation.channel.id === selectedId;
        const count = selected ? 0 : unread[conversation.channel.id] || 0;
        return <button key={conversation.channel.id} className={`channel-item ${styles.dmItem} ${selected ? "selected" : ""} ${count ? "unread" : ""}`}
          aria-pressed={selected} onClick={() => onSelect(conversation)}>
          <Avatar name={conversation.user.name} src={conversation.user.avatar} still={conversation.user.avatarStill} size="sm" status={presence[conversation.user.id]} />
          <span className="dm-text"><span className="dm-name">{conversation.user.name}</span><small className="dm-preview">{previewText(conversation, selfId)}</small></span>
          <Badge count={count} label={unreadLabel(count)} />
        </button>;
      })}
    </nav>
  </aside>;
}

/** The open conversation, or an invitation to start one. */
export function DirectMessages({ conversation, realtime, revision, self, readState, onRead, onNew, profileOpen, onProfile, servers = [], onJoined, onInviteOpen, covered = false, focusId, focusKey }: {
  conversation: DirectConversation | undefined;
  /** Opens the history at this message and highlights it; a new `focusKey` jumps again. */
  focusId?: string;
  focusKey?: number;
  realtime: Realtime;
  revision: number;
  self: User;
  /** The read marker of the open conversation: `undefined` while loading, `null` when there is none. */
  readState?: ReadState | null;
  onRead: (channelId: string, messageId: string, remaining: number) => void;
  onNew: () => void;
  servers?: Server[]; onJoined?: (server: Server) => void; onInviteOpen?: (code: string) => void;
  /** The profile panel beside the conversation, and the button that shows or hides it. */
  profileOpen?: boolean;
  onProfile?: () => void;
  /** Hidden behind the conversation list (on a phone): nothing counts as read. */
  covered?: boolean;
}) {
  const t = useT(dms);
  if (!conversation) {
    return <main className="dm-main">
      <div className="empty-state">
        <span className="empty-icon"><MessageCircle size={34} /></span>
        <h1>{t("directMessages")}</h1>
        <p>{t("emptyText")}</p>
        <button className="button primary" onClick={onNew}><Plus size={16} />{t("newMessage")}</button>
      </div>
    </main>;
  }
  const { channel, user } = conversation;
  const readHere = useStableCallback((messageId: string, remaining: number) => onRead(channel.id, messageId, remaining));
  return <main className="channel-main">
    <header className="channel-header">
      <Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="sm" />
      <div><h1>{user.name}</h1><p>{t("directMessage")}</p></div>
      {onProfile && <button className={`icon-button ${profileOpen ? "active" : ""}`} aria-pressed={profileOpen}
        aria-label={profileOpen ? t("hideProfile") : t("showProfile")} title={profileOpen ? t("hideProfile") : t("showProfile")} onClick={onProfile}><Users size={20} /></button>}
    </header>
    <TextChannel key={`${channel.id}:${focusId ? focusKey ?? "" : ""}`} channel={channel} peer={user} autoFocus realtime={realtime} revision={revision} self={self} focusId={focusId}
      servers={servers} onJoined={onJoined} onInviteOpen={onInviteOpen} covered={covered}
      readState={readState} onRead={readHere} />
  </main>;
}

const ACTIONS = {
  none: "addFriend",
  outgoing: "requestSent",
  incoming: "acceptFriendRequest",
  friends: "friends",
} as const satisfies Record<Friendship, string>;

/** The other person's profile, beside a direct conversation. */
export function DirectProfilePanel({ user, friendship, status, onAddFriend }: {
  user: User;
  /** From the live friends list, so the panel follows changes at once. */
  friendship: Friendship;
  status?: PresenceStatus;
  onAddFriend: () => Promise<void>;
}) {
  const t = useT(dms);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void api.profile(user.id, controller.signal)
      .then(result => { if (!controller.signal.aborted) setProfile(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
    return () => controller.abort();
  }, [user.id, friendship]);

  async function add() {
    setBusy(true);
    setError("");
    try { await onAddFriend(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }

  const person = profile?.user.id === user.id ? { ...profile.user, ...user } : user;
  return <aside className={styles.dmProfile} aria-label={t("profileOf", { name: user.name })}>
    <div className="profile-preview">
      <div className="profile-banner" style={{ background: bannerColor(person.banner) }} />
      <Avatar name={person.name} src={person.avatar} still={person.avatarStill} size="xl" status={status} className="profile-avatar" />
      <strong>{person.name}</strong>
      {person.pronouns && <span>{person.pronouns}</span>}
      <div className="detail-card"><h3 className="eyebrow">{t("aboutMe")}</h3><p className="profile-bio">{person.bio || t("bioEmpty")}</p></div>
      {profile && <div className="detail-card"><h3 className="eyebrow">{t("memberSince")}</h3>
        <p>{formatDate(profile.memberSince)}</p></div>}
      {profile && <div className="detail-card"><h3 className="eyebrow">{t("mutualServers", { count: profile.mutualServers.length })}</h3>
        {profile.mutualServers.length
          ? <ul className={styles.mutualServers}>{profile.mutualServers.map(server => <li key={server.id}>
            <span className={styles.mutualServerName}><Avatar name={server.name} src={server.icon} size="xs" square />{server.name}</span>
            {/* The person's roles in each shared server. */}
            <RoleBadges badge={{ owner: !!server.owner, roles: server.roles ?? [] }} label={t("rolesIn", { name: person.name, server: server.name })} />
          </li>)}</ul>
          : <p className="muted">{t("noMutualServers")}</p>}
      </div>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {friendship === "friends" || friendship === "outgoing"
        ? <p className={styles.friendState}>{friendship === "friends" ? <><UserCheck size={16} />{t("youAreFriends")}</> : <><Clock size={16} />{t("friendRequestSent")}</>}</p>
        : <button className="button primary small full" disabled={busy} onClick={() => void add()}><UserPlus size={16} />{t(ACTIONS[friendship])}</button>}
    </div>
  </aside>;
}

/** Picks someone from the user's servers to talk to. */
export function NewMessageDialog({ selfId, onPick, onClose }: {
  selfId: string;
  onPick: (user: User) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT(dms);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<User[]>([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) { setPeople([]); setSearching(false); return; }
    const controller = new AbortController();
    setSearching(true);
    // Wait for a pause in typing before asking the API.
    const timer = setTimeout(() => {
      void api.search(q, undefined, controller.signal)
        .then(result => { setPeople(result.people.filter(person => person.id !== selfId)); setError(""); })
        .catch(cause => { if (!controller.signal.aborted) setError(message(cause)); })
        .finally(() => { if (!controller.signal.aborted) setSearching(false); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, selfId]);

  async function pick(person: User) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await onPick(person); }
    catch (cause) { setError(message(cause)); setBusy(false); }
  }

  return <dialog ref={ref} className="action-dialog" aria-labelledby="new-dm-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><h2 id="new-dm-title">{t("newMessage")}</h2><button type="button" className="icon-button" aria-label={tc("close")} disabled={busy} onClick={onClose}><X size={20} /></button></div>
    <p className="lede">{t("newMessageIntro")}</p>
    <div className="search-field"><Search size={16} /><label className="sr-only" htmlFor="new-dm-search">{t("searchPeople")}</label>
      <input id="new-dm-search" className="search-input" autoFocus placeholder={t("searchByName")} value={query} onChange={event => setQuery(event.target.value)} /></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {searching && <p className="muted" role="status">{t("searching")}</p>}
    {!searching && query.trim() && !people.length && !error && <p className="dialog-empty">{t("nobodyFound")}</p>}
    <ul className={styles.personList} aria-label={t("people")}>
      {people.map(person => <li key={person.id}><button className={`channel-item ${styles.dmItem}`} disabled={busy} onClick={() => void pick(person)}>
        <Avatar name={person.name} src={person.avatar} still={person.avatarStill} size="sm" /><span>{person.name}</span>
      </button></li>)}
    </ul>
  </dialog>;
}
