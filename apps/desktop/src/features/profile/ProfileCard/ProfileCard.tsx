import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Ban, Gamepad2, MessageCircle, MonitorUp, PhoneCall, UserCheck, UserPlus, UserRound, UserX, Volume2 } from "lucide-react";
import type { Activity, BannerColor, Channel, User } from "@noxxie/shared";
import type { FriendsState } from "@/hooks/useFriends";
import { activityDetail, activityLabel } from "@/lib/activity";
import { mediaUrl, message } from "@/lib/api";
import { motionSrc, useReducedMotion } from "@/lib/motion";
import { MediaViewer, type Media } from "@/features/chat/MessageContent";
import { SEPARATOR, useContextMenu, type MenuEntry } from "@/shared/ContextMenu";
import { friendshipWith } from "@/features/dms/Friends";
import { BanDialog, canBanUser, RoleBadges, useCanBan, useServerRoles } from "@/features/servers/ServerRoles";
import { useT } from "@/i18n";
import { profile } from "@/locales/profile";
import { Avatar } from "@/shared/ui";
import styles from "./ProfileCard.module.css";

const ActivityContext = createContext<Record<string, Activity>>({});

/** What a user is doing right now, if they share it. */
export const useActivity = (userId: string): Activity | undefined => useContext(ActivityContext)[userId];

/**
 * Where each person is in a voice room of the server, by user id. Only rooms
 * the signed-in user can see are listed, so a private room never shows up.
 */
export type RoomPresence = Record<string, { channel: Channel; screen: boolean }>;

const RoomContext = createContext<RoomPresence>({});

/** The voice room a user is in (among those we can see), if any. */
export const useRoom = (userId: string): RoomPresence[string] | undefined => useContext(RoomContext)[userId];

/** The voice room someone is in, and whether they share their screen there. */
export function RoomLine({ room }: { room: RoomPresence[string] }) {
  const t = useT(profile);
  return <div className={styles.activityLine}>
    {room.screen ? <MonitorUp size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}
    <div><strong>{room.channel.name}</strong><small>{room.screen ? t("sharingScreen") : t("inVoiceRoom")}</small></div>
  </div>;
}

export function ActivityLine({ activity }: { activity: Activity }) {
  const t = useT(profile);
  const detail = activityDetail(activity);
  const [broken, setBroken] = useState<string | null>(null);
  const image = activity.image && activity.image !== broken ? activity.image : null;
  return <div className={`${styles.activityLine} ${image ? styles.withArt : ""}`} title={activity.source === "discord" ? t("activitySynced") : undefined}>
    {image
      ? <img className={styles.activityArt} src={image} alt={activity.imageText || activity.name} title={activity.imageText || undefined} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(image)} />
      : <Gamepad2 size={16} aria-hidden="true" />}
    <div><strong>{activityLabel(activity)}</strong>{detail && <small>{detail}</small>}</div>
  </div>;
}

/** Banner colors; `name` is in the current language, read when shown. */
export const BANNER_COLORS: { id: BannerColor; readonly name: string; value: string }[] = ([
  { id: "brand", key: "bannerPurple", value: "var(--brand)" },
  { id: "green", key: "bannerGreen", value: "#157a3f" },
  { id: "amber", key: "bannerAmber", value: "#8a5a00" },
  { id: "red", key: "bannerRed", value: "#c11f2d" },
  { id: "graphite", key: "bannerGraphite", value: "#4f4b5c" },
] as const).map(({ id, key, value }) => ({ id, value, get name() { return profile.t(key); } }));

export function bannerColor(banner: BannerColor | undefined) {
  return (BANNER_COLORS.find(color => color.id === banner) || BANNER_COLORS[0]).value;
}

/** The banner color, with the user's GIF over it (a still frame under reduced motion). */
export function ProfileBanner({ user }: { user: Pick<User, "banner" | "bannerGif" | "bannerStill"> }) {
  const reduced = useReducedMotion();
  const [failed, setFailed] = useState<string | null>(null);
  const gif = user.bannerGif ? motionSrc(user.bannerGif, user.bannerStill, reduced) : null;
  return <div className="profile-banner" style={{ background: bannerColor(user.banner) }}>
    {gif && gif !== failed && <img className={styles.profileBannerGif} src={gif} alt="" referrerPolicy="no-referrer" draggable={false} onError={() => setFailed(gif)} />}
  </div>;
}

/** Banner, avatar, name, pronouns and "Sobre mim". */
export function ProfileSummary({ user, subtitle, onAvatarClick }: { user: User; subtitle?: string; onAvatarClick?: () => void }) {
  const t = useT(profile);
  const activity = useActivity(user.id);
  const room = useRoom(user.id);
  const avatar = (status?: "online") => {
    const image = <Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="xl" status={status} className="profile-avatar" />;
    return onAvatarClick && user.avatar
      ? <button type="button" className={styles.avatarView} aria-label={t("viewAvatar", { name: user.name })} onClick={onAvatarClick}>{image}</button>
      : image;
  };
  // Authors known only from imported Discord messages have no noxxie profile.
  if (user.discord) {
    return <>
      <div className="profile-banner" style={{ background: bannerColor("graphite") }} />
      {avatar()}
      <strong>{user.name}</strong>
      <span>@{user.discord} · Discord</span>
      <div className="detail-card"><p className="muted">{t("discordOnly")}</p></div>
    </>;
  }
  return <>
    <ProfileBanner user={user} />
    {avatar("online")}
    <strong>{user.name}</strong>
    {(subtitle ?? user.pronouns) && <span>{subtitle ?? user.pronouns}</span>}
    {(activity || room) && <div className="detail-card"><h3 className="eyebrow">{t("now")}</h3>
      {activity && <ActivityLine activity={activity} />}
      {room && <RoomLine room={room} />}
    </div>}
    <div className="detail-card"><h3 className="eyebrow">{t("aboutMe")}</h3><p className="profile-bio">{user.bio || t("emptyBio")}</p></div>
  </>;
}

type Open = (user: User, anchor: HTMLElement) => void;
const ProfileContext = createContext<Open>(() => {});

/** Opens a user's profile card next to the clicked element. */
export const useProfileCard = () => useContext(ProfileContext);

/** Calling people into the voice room the user is in. */
export interface CallAction {
  /** The room's name, for "Chamar para …". */
  roomName: string;
  /** Whether this person can be called: a member of the room's server who is not in it. */
  canCall: (user: User) => boolean;
  onCall: (user: User) => void;
}

/** What the user menu offers besides the profile: friend requests, direct messages and calls. */
interface UserActions {
  selfId?: string;
  friends?: Pick<FriendsState, "friends" | "incoming" | "outgoing" | "add" | "accept" | "remove">;
  onMessage?: (user: User) => void;
  call?: CallAction;
}
const UserActionsContext = createContext<UserActions>({});

/**
 * Hosts the profile card. `profiles` holds the latest known version of each
 * user, so a card opened from an old message still shows the current profile.
 */
export function ProfileCardProvider({ profiles, activities = {}, rooms = {}, selfId, onMessage, friends, call, children }: {
  profiles: Record<string, User>;
  /** Current activity of each user, by id. */
  activities?: Record<string, Activity>;
  /** The voice room each user is in, among the rooms the signed-in user can see. */
  rooms?: RoomPresence;
  /** The signed-in user, who cannot message themselves. */
  selfId?: string;
  /** Opens a direct conversation with someone. */
  onMessage?: (user: User) => void;
  /** Friends and requests, for the user menu's friend request item. */
  friends?: UserActions["friends"];
  /** Absent outside a voice room. */
  call?: CallAction;
  children: ReactNode;
}) {
  const t = useT(profile);
  const [open, setOpen] = useState<{ user: User; anchor: HTMLElement } | null>(null);
  const [viewing, setViewing] = useState<Media | null>(null);
  const reduced = useReducedMotion();
  const close = useCallback(() => setOpen(null), []);
  const user = open && (profiles[open.user.id] || open.user);
  const canMessage = !!onMessage && !!user && user.id !== selfId && !user.discord;
  const canCall = !!call && !!user && user.id !== selfId && !user.discord && call.canCall(user);
  const show = useCallback<Open>((user, anchor) => setOpen({ user, anchor }), []);
  const actions = useMemo(() => ({ selfId, friends, onMessage, call }), [selfId, friends, onMessage, call]);
  return <ActivityContext.Provider value={activities}><RoomContext.Provider value={rooms}><ProfileContext.Provider value={show}><UserActionsContext.Provider value={actions}>
    {children}
    {open && user && <ProfilePopover user={user} anchor={open.anchor} onClose={close}
      onAvatarClick={() => {
        if (!user.avatar) return;
        setViewing({ url: mediaUrl(motionSrc(user.avatar, user.avatarStill, reduced)), name: t("avatarOf", { name: user.name }), kind: "image" });
        close();
      }}
      onMessage={canMessage ? () => { close(); onMessage(user); } : undefined}
      call={canCall ? { label: t("callTo", { room: call.roomName }), onCall: () => { close(); call.onCall(user); } } : undefined} />}
    {viewing && <MediaViewer media={viewing} onClose={() => setViewing(null)} />}
  </UserActionsContext.Provider></ProfileContext.Provider></RoomContext.Provider></ActivityContext.Provider>;
}

/**
 * The right-click menu of a person: their profile, a friend request (or
 * undoing it), a direct message, a call into the user's voice room and, for
 * who may, banning them from the open server. Render `element` next to where
 * `open` is called.
 */
export function useUserMenu() {
  const t = useT(profile);
  const openProfile = useProfileCard();
  const { selfId, friends, onMessage, call } = useContext(UserActionsContext);
  const roles = useServerRoles();
  const menu = useContextMenu();
  const [banning, setBanning] = useState<User | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(""), 5000);
    return () => clearTimeout(timer);
  }, [error]);

  /**
   * `where`: where the person is, shown under their name above the items.
   * `actions`: of where the person shows up (a call), before the ban.
   */
  const open = useCallback((event: ReactMouseEvent, user: User, { where, actions = [] }: { where?: string; actions?: MenuEntry[] } = {}) => {
    const anchor = event.currentTarget as HTMLElement;
    // Authors known only from imported Discord messages have just a profile.
    const person = user.id !== selfId && !user.discord;
    const friendship = friends && person ? friendshipWith(friends, user.id) : null;
    const run = (change: () => Promise<unknown>) => { setError(""); void change().catch(cause => setError(message(cause))); };
    menu.open(event, t("actionsOf", { name: user.name }), [
      { label: t("viewProfile"), icon: UserRound, onSelect: () => openProfile(user, anchor) },
      friendship === "none" && { label: t("sendFriendRequest"), icon: UserPlus, onSelect: () => run(() => friends!.add(user.id)) },
      friendship === "outgoing" && { label: t("cancelFriendRequest"), icon: UserX, onSelect: () => run(() => friends!.remove(user.id)) },
      friendship === "incoming" && { label: t("acceptFriendRequest"), icon: UserCheck, onSelect: () => run(() => friends!.accept(user.id)) },
      person && onMessage && { label: t("sendDirectMessage"), icon: MessageCircle, onSelect: () => onMessage(user) },
      person && call?.canCall(user) && { label: t("callTo", { room: call.roomName }), icon: PhoneCall, onSelect: () => call.onCall(user) },
      SEPARATOR,
      ...actions,
      SEPARATOR,
      canBanUser(roles, user.id) && { label: t("banUser"), icon: Ban, danger: true, onSelect: () => setBanning(user) },
    ], where === undefined ? undefined : <>
      <Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="md" />
      <span><strong>{user.name}</strong>{where && <small>{where}</small>}</span>
    </>);
  }, [selfId, friends, onMessage, call, roles, openProfile, menu.open, t]);

  const element = <>
    {menu.element}
    {banning && roles.serverId && <BanDialog serverId={roles.serverId} serverName={roles.serverName} user={banning} onClose={() => setBanning(null)} />}
    {error && <div className="floating-notice" role="alert">{error}</div>}
  </>;
  return { open, element };
}

function ProfilePopover({ user, anchor, onClose, onMessage, call, onAvatarClick }: {
  user: User;
  anchor: HTMLElement;
  onClose: () => void;
  onMessage?: () => void;
  call?: { label: string; onCall: () => void };
  onAvatarClick: () => void;
}) {
  const t = useT(profile);
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const { serverId, serverName, badges } = useServerRoles();
  const badge = badges[user.id];
  const canBan = useCanBan(user.id);
  const [banning, setBanning] = useState(false);

  useLayoutEffect(() => {
    const card = ref.current!.getBoundingClientRect();
    const target = anchor.getBoundingClientRect();
    const margin = 12;
    // Beside the anchor when it fits, otherwise on its left; always on screen.
    let left = target.right + margin;
    if (left + card.width > window.innerWidth - margin) left = target.left - card.width - margin;
    left = Math.max(margin, Math.min(left, window.innerWidth - card.width - margin));
    const top = Math.max(margin, Math.min(target.top, window.innerHeight - card.height - margin));
    setPosition({ left, top });
  }, [anchor, user]);

  useEffect(() => {
    ref.current?.focus();
    const close = (event: PointerEvent | KeyboardEvent) => {
      // The ban dialog opened from the card handles its own keys and clicks.
      if (banning) return;
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !ref.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) {
        // Escape closes only the card, not the dialog it was opened from.
        if (event instanceof KeyboardEvent) event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [anchor, onClose, banning]);

  useEffect(() => () => { if (anchor.isConnected) anchor.focus(); }, [anchor]);

  // A modal dialog sits in the top layer and makes the rest of the page inert,
  // so a card opened from inside one has to live in it to show above it.
  return createPortal(<div ref={ref} className={`profile-preview ${styles.profileCard}`} role="dialog" aria-label={t("profileOf", { name: user.name })} tabIndex={-1}
    style={position ? { left: position.left, top: position.top } : { visibility: "hidden" }}>
    <ProfileSummary user={user} onAvatarClick={onAvatarClick} />
    {badge && (badge.owner || badge.roles.length > 0) && <div className="detail-card"><h3 className="eyebrow">{t("rolesIn", { server: serverName })}</h3><RoleBadges badge={badge} /></div>}
    {onMessage && <button type="button" className="button primary small full" onClick={onMessage}><MessageCircle size={16} />{t("sendMessage")}</button>}
    {call && <button type="button" className="button soft small full" onClick={call.onCall}><PhoneCall size={16} />{call.label}</button>}
    {canBan && serverId && <button type="button" className="button danger-soft small full" onClick={() => setBanning(true)}><Ban size={16} />{t("banFrom", { server: serverName })}</button>}
    {banning && serverId && <BanDialog serverId={serverId} serverName={serverName} user={user} onClose={() => setBanning(false)} onBanned={onClose} />}
  </div>, anchor.closest("dialog[open]") ?? document.body);
}

/** A user's name that opens their profile card. */
export function ProfileButton({ user, className = "", children, title }: { user: User; className?: string; children?: ReactNode; title?: string }) {
  const open = useProfileCard();
  const menu = useUserMenu();
  return <>
    <button type="button" className={`${styles.profileTrigger} ${className}`} title={title} aria-haspopup="dialog"
      onClick={event => open(user, event.currentTarget)} onContextMenu={event => menu.open(event, user)}>{children ?? user.name}</button>
    {menu.element}
  </>;
}
