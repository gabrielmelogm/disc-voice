import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowLeft, LogIn, Maximize2, MessageSquareText, Minimize2, Plus, RefreshCw, WifiOff, X } from "lucide-react";
import type { Channel, DiscordAccount, Server, User, VoiceParticipant } from "@noxxie/shared";
import { api, message } from "@/lib/api";
import { accessOf, can, rolesOf, type Access, type MemberBadge } from "@/lib/roles";
import { usePictureInPicture } from "@/lib/pip";
import { onTrayAction, recentServers, rememberServer, syncTray, syncTrayLabels } from "@/lib/tray";
import { onNotificationClick, type NotificationTarget } from "@/lib/notifications";
import { SLEEPS_IN_TRAY, useTraySleep } from "@/lib/traySleep";
import { useT } from "@/i18n";
import { common } from "@/locales/common";
import { workspace } from "@/locales/workspace";
import { useDiscordCallPresence } from "@/lib/discordPresence";
import { useUpdateChecks } from "@/lib/updater";
import { useActivities } from "@/hooks/useActivities";
import { useDirectMessages } from "@/hooks/useDirectMessages";
import { useFriends } from "@/hooks/useFriends";
import { useMembers } from "@/hooks/useMembers";
import { usePins } from "@/hooks/usePins";
import { useRoles } from "@/hooks/useRoles";
import { usePresenceStatus } from "@/hooks/usePresenceStatus";
import { useNotifications } from "@/hooks/useNotifications";
import { useRealtime } from "@/hooks/useRealtime";
import { useStableCallback } from "@/hooks/useStableCallback";
import { isCompact, useCompact } from "@/hooks/useCompact";
import { synced } from "@/lib/realtime";
import { useUnread } from "@/hooks/useUnread";
import { useVoice } from "@/hooks/useVoice";
import { GameOverlayHost } from "@/hooks/useGameOverlay";
import { useVoiceRings, type IncomingRing } from "@/hooks/useVoiceRings";
import { AppBar, ScreenAskDialog } from "@/features/workspace/AppBar";
import { useShortcut } from "@/lib/shortcuts";
import { ChannelDetails, ChannelHeader, DETAILS_MAX, DETAILS_MIN, roomPresence, voiceOccupants } from "@/features/workspace/ChannelDetails";
import { usePanelWidth } from "@/shared/FloatingPanel";
import { MembersDialog } from "@/features/servers/Members";
import { LeaveServerDialog } from "@/features/servers/LeaveServerDialog";
import { ChannelSidebar, DeleteChannelDialog } from "@/features/workspace/ChannelSidebar";
import { DirectMessages, DirectMessagesSidebar, DirectProfilePanel, NewMessageDialog } from "@/features/dms/DirectMessages";
import { PipView } from "@/features/voice/PipView";
import { useDesktopOverlay } from "@/features/voice/ScreenAnnotations";
import { FriendsPage, friendshipWith } from "@/features/dms/Friends";
import { DiscordOnboarding } from "@/features/discord/DiscordOnboarding";
import { ProfileCardProvider, useProfileCard, type CallAction } from "@/features/profile/ProfileCard";
import { IncomingCall, RingNoticeToast } from "@/features/voice/IncomingCall";
import type { CommandContext, SearchDialog as SearchDialogType, SearchPick } from "@/features/workspace/SearchDialog";
import { ServerRolesProvider, type ServerRoles } from "@/features/servers/ServerRoles";
import { settingsPages } from "@/lib/serverSettingsPages";
import { ServerDialog, type DialogMode } from "@/features/servers/ServerDialog";
import { ServersDialog } from "@/features/servers/ServersDialog";
import type { SettingsPage } from "@/features/settings/Settings";

// Opened on demand: each loads the first time it opens, not with the app.
const Settings = lazy(() => import("@/features/settings/Settings").then(m => ({ default: m.Settings })));
const ServerSettings = lazy(() => import("@/features/servers/ServerSettings").then(m => ({ default: m.ServerSettings })));
const DiscordImportDialog = lazy(() => import("@/features/discord/DiscordImportDialog").then(m => ({ default: m.DiscordImportDialog })));
const SearchDialog = lazy(() => import("@/features/workspace/SearchDialog").then(m => ({ default: m.SearchDialog })));
const FilesDrawer = lazy(() => import("@/features/chat/FilesDrawer").then(m => ({ default: m.FilesDrawer })));
import { TextChannel } from "@/features/chat/TextChannel";
import { PinnedMessages } from "@/features/chat/PinnedMessages";
import { CallStatus, VoiceChannel, VoiceDevices } from "@/features/voice/VoiceChannel";
import styles from "./ServerWorkspace.module.css";

type View = "server" | "dms";
/** On a phone only one shows at a time: the list (channels or conversations) or what is open from it. */
type Pane = "list" | "open";

const LAST_CHANNELS_KEY = "noxxie.lastChannels";

/** The channel last open in each server, on this device. */
function lastChannels(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LAST_CHANNELS_KEY) || "{}");
    return value && typeof value === "object" ? value as Record<string, string> : {};
  } catch { return {}; }
}

function rememberChannel(serverId: string, channelId: string) {
  try { localStorage.setItem(LAST_CHANNELS_KEY, JSON.stringify({ ...lastChannels(), [serverId]: channelId })); }
  catch { /* storage unavailable */ }
}

export function ServerWorkspace({ user, joinedServer, onLogout, onAccountDeleted, onUserChange }: {
  user: User; joinedServer: Server | null; onLogout: () => Promise<void>; onUserChange: (user: User) => void;
  /** The account is gone: back to the sign-in screen. */
  onAccountDeleted: () => void;
}) {
  const t = useT(workspace);
  const tc = useT(common);
  const [servers, setServers] = useState<Server[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<View>("server");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState<SettingsPage>("overview");
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogMode | null>(null);
  const [loading, setLoading] = useState(true);
  const [channelLoading, setChannelLoading] = useState(false);
  const [error, setError] = useState("");
  const [channelError, setChannelError] = useState("");
  const [logoutError, setLogoutError] = useState("");
  const [reload, setReload] = useState(0);
  const [channelReload, setChannelReload] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [searching, setSearching] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  // "Gerenciar servidores": the grid with every server.
  const [serversOpen, setServersOpen] = useState(false);
  // Message to scroll to when its text channel opens (from a search result).
  const [focusMessage, setFocusMessage] = useState<{ channelId: string; messageId: string; nonce: number } | null>(null);
  // Channel to open once another server's channel list arrives (e.g. returning to a call).
  const pendingChannel = useRef<string | null>(null);
  const realtime = useRealtime(selected);
  // When to fetch what live events then keep current (see `synced`): the server's data once its
  // subscription is acknowledged, so once per switch; a conversation once per connection.
  const serverSync = synced(realtime, selected);
  const accountSync = synced(realtime);
  // Members, roles and pins wait for a first connection, as they always did.
  const liveSync = Math.max(serverSync, 0);
  const activities = useActivities(realtime.client, realtime.connection);
  const [discordOpen, setDiscordOpen] = useState(false);
  const { voice, state: voiceState } = useVoice(realtime.client);
  const pip = usePictureInPicture(voiceState);
  // Pointers and drawings on the monitor we share, wherever we are in the app, unless turned off when sharing.
  useDesktopOverlay(voice.annotations, voiceState.peerId, voiceState.screenInfo,
    voiceState.screen === "live" && !!voiceState.channel && voiceState.screenOverlay, voiceState.participants);
  const [participants, setParticipants] = useState<Record<string, VoiceParticipant[]>>({});
  // Latest profile of each user seen in a profile update, for the profile cards.
  const [profiles, setProfiles] = useState<Record<string, User>>({});
  const dms = useDirectMessages(realtime.client, realtime.connection);
  const friends = useFriends(realtime.client, realtime.connection);
  const members = useMembers(realtime.client, liveSync, selected);
  const serverRoles = useRoles(realtime.client, liveSync, selected);
  const [serverSettingsOpen, setServerSettingsOpen] = useState(false);
  // "Sair de …": the confirmation to leave the open server.
  const [leavingServer, setLeavingServer] = useState(false);
  // Why a server disappeared (deleted by its owner, or the user was banned).
  const [notice, setNotice] = useState("");
  const myStatus = usePresenceStatus(realtime.client, realtime.connection);
  const [membersOpen, setMembersOpen] = useState(false);
  const presence = Object.fromEntries(friends.friends.map(f => [f.user.id, f.status]));
  const people = useMemo(() => members.members.map(m => m.user), [members.members]);
  // The open conversation; none shows the friends page.
  const [dmId, setDmId] = useState<string | null>(null);
  const [newDm, setNewDm] = useState(false);
  const [dmError, setDmError] = useState("");
  const compact = useCompact();
  const [pane, setPane] = useState<Pane>("list");
  const [dmPane, setDmPane] = useState<Pane>("list");
  // On a phone the panel would cover the whole chat: it opens only when asked.
  const [detailsOpen, setDetailsOpen] = useState(() => !isCompact());
  const [detailsWidth, setDetailsWidth] = usePanelWidth("noxxie.detailsWidth", 320, DETAILS_MIN, DETAILS_MAX);
  const [profileOpen, setProfileOpen] = useState(() => !isCompact());
  /** Width of the call chat panel while it is open. */
  const [roomPanel, setRoomPanel] = useState<number | null>(null);
  const dmDialog = useRef<HTMLDivElement>(null);
  // The window takes focus unless something inside it (the conversation's composer) already did.
  useEffect(() => {
    const dialog = dmDialog.current;
    if (view === "dms" && dialog && !dialog.contains(document.activeElement)) dialog.focus();
  }, [view]);
  const [dmExpanded, setDmExpanded] = useState(false);
  const unread = useUnread(realtime.client, serverSync, { userId: user.id });
  const server = servers.find(s => s.id === selected);
  const rolesValue = useMemo<ServerRoles | null>(() => {
    if (!server) return null;
    const badges: Record<string, MemberBadge> = {};
    const access: Record<string, Access> = {};
    for (const member of members.members) {
      badges[member.user.id] = { owner: member.owner, roles: rolesOf(member, serverRoles.roles) };
      access[member.user.id] = accessOf(member, serverRoles.roles);
    }
    // The owner can do everything even before the members list arrives.
    const self = access[user.id] ?? accessOf(server.ownerId === user.id ? { owner: true, roles: [] } : undefined, serverRoles.roles);
    return { serverId: server.id, serverName: server.name, roles: serverRoles.roles, badges, access, self };
  }, [server, members.members, serverRoles.roles, user.id]);
  const selfAccess = rolesValue?.self;
  const serversRef = useRef(servers);
  serversRef.current = servers;

  /** A server the user lost: gone from the list, and closed (with its dialogs) if it was open. */
  const removeServer = useCallback((id: string, reason: string) => {
    const rest = serversRef.current.filter(s => s.id !== id);
    setServers(current => current.filter(s => s.id !== id));
    setSelected(open => open === id ? rest[0]?.id ?? null : open);
    setDialog(current => current && "server" in current && current.server.id === id ? null : current);
    setNotice(reason);
  }, []);
  // Channel waiting for the user to confirm its deletion.
  const [deletingChannel, setDeletingChannel] = useState<{ channel: Channel; busy: boolean; error: string } | null>(null);
  /** A channel that is gone: out of the list, and the open one moves to the first text channel left. */
  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  const dropChannel = useCallback((id: string) => {
    const rest = channelsRef.current.filter(c => c.id !== id);
    setChannels(current => current.filter(c => c.id !== id));
    setChannelId(open => open === id ? (rest.find(c => c.type === "text") || rest[0])?.id ?? null : open);
    setDeletingChannel(current => current?.channel.id === id && !current.busy ? null : current);
    setDialog(current => current?.kind === "edit-channel" && current.channel.id === id ? null : current);
  }, []);
  const channel = channels.find(c => c.id === channelId);
  const pins = usePins(realtime.client, liveSync, channel?.type === "text" ? channel.id : null);
  // The text channel whose "Fixadas" tab is open: another channel opens on its conversation.
  const [pinsOpen, setPinsOpen] = useState<string | null>(null);
  const conversation = dms.conversations.find(c => c.channel.id === dmId);
  const inCall = !!voiceState.channel && voiceState.status !== "error";
  const asleep = useTraySleep(inCall || pip.active);
  const voiceChannels = channels.filter(c => c.type === "voice");
  // Only the rooms we can see: the list and the profile card never name a private room.
  const rooms = useMemo(() => roomPresence(channels.filter(c => c.type === "voice"), voiceOccupants(participants, voiceState)), [channels, participants, voiceState]);
  const rings = useVoiceRings({ realtime: realtime.client, connected: realtime.status === "connected", user, status: myStatus.status });
  // Moved to another room by the moderation: the screen follows the call if it showed the old room.
  const lastCallRoom = useRef<string | null>(null);
  useEffect(() => {
    const room = voiceState.channel;
    if (!room) return;
    const previous = lastCallRoom.current;
    lastCallRoom.current = room.id;
    if (previous && previous !== room.id && channelId === previous && room.serverId === selected) setChannelId(room.id);
  }, [voiceState.channel, channelId, selected]);
  useUpdateChecks(realtime.client);
  useNotifications({
    realtime: realtime.client,
    user,
    status: myStatus.status,
    voiceState,
    // On a phone, a list on screen hides the channel or conversation behind it.
    viewingChannelId: compact && (view === "dms" ? dmPane : pane) === "list" ? null
      : view === "dms" ? conversation?.channel.id ?? null : view === "server" && channel && channel.type !== "dm" ? channel.id : null,
    channels,
  });

  useEffect(() => realtime.client.onEvent(event => {
    if (event.type === "channel.created" && event.channel.serverId === selected) {
      setChannels(current => current.some(c => c.id === event.channel.id) ? current : [...current, event.channel]);
    }
    if (event.type === "channel.updated" && event.channel.serverId === selected) {
      setChannels(current => current.map(c => c.id === event.channel.id ? { ...c, ...event.channel } : c));
    }
    if (event.type === "channel.deleted" && event.serverId === selected) dropChannel(event.channelId);
    // An imported channel opens for messages when its import is done.
    if (event.type === "discord.import" && event.serverId === selected) {
      const readOnly = event.import.phase === "history";
      // An existing empty channel (e.g. #geral) may be the one receiving the history.
      setChannels(current => current.map(c => c.id === event.import.channelId && (!!c.readOnly !== readOnly || c.source !== "discord")
        ? { ...c, readOnly, source: "discord" } : c));
    }
    if (event.type === "server.snapshot" && event.serverId === selected) {
      setParticipants(event.channels);
    }
    if (event.type === "voice.participants" && event.serverId === selected) {
      setParticipants(current => ({ ...current, [event.channelId]: event.participants }));
    }
    if (event.type === "user.updated") {
      setProfiles(current => ({ ...current, [event.user.id]: event.user }));
      // The broadcast leaves out the e-mail address; keep the account's own.
      if (event.user.id === user.id) onUserChange({ ...event.user, email: user.email });
    }
    if (event.type === "server.updated") {
      setServers(current => current.map(s => s.id === event.server.id ? { ...s, ...event.server } : s));
    }
    if (event.type === "server.deleted" || event.type === "server.banned" || event.type === "server.left") {
      removeServer(event.serverId, workspace.t(event.type === "server.deleted" ? "serverDeleted"
        : event.type === "server.banned" ? "serverBanned" : "serverLeft", { name: event.serverName }));
    }
  }), [realtime.client, selected, user.id, onUserChange, removeServer, dropChannel]);

  useEffect(() => { if (realtime.status !== "connected") setParticipants({}); }, [realtime.status]);

  // Signed in with Discord and not asked yet what the integration may use.
  const [onboarding, setOnboarding] = useState<DiscordAccount | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.discord(controller.signal)
      .then(status => { if (status.account?.consentPending) setOnboarding(status.account); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  // The tray icon shows whether the user is in a call; its menu lists the recent servers.
  useEffect(() => { if (selected) rememberServer(selected); }, [selected]);
  useEffect(() => { if (channel?.serverId) rememberChannel(channel.serverId, channel.id); }, [channel?.serverId, channel?.id]);
  const callName = inCall ? voiceState.channel?.name ?? null : null;
  useEffect(() => {
    syncTray({ call: callName, muted: voiceState.muted, recent: recentServers(servers) });
  }, [callName, voiceState.muted, servers, selected]);
  // Logged out: back to the plain icon, with no servers in the menu.
  useEffect(() => () => syncTray({ call: null, muted: false, recent: [] }), []);
  // The tray menu's texts follow the app's language.
  useEffect(() => syncTrayLabels(), [t]);
  // Discord shows "noxxie · Em um canal de voz" while the user is in a call.
  const callChannel = inCall ? voiceState.channel : null;
  useDiscordCallPresence(callChannel ? {
    channelId: callChannel.id,
    channel: callChannel.name,
    server: servers.find(s => s.id === callChannel.serverId)?.name ?? "",
  } : null);

  const trayActions = useRef({ openServer: (_id: string) => {}, toggleMute: () => {} });
  useEffect(() => {
    trayActions.current = {
      openServer: id => {
        const next = servers.find(s => s.id === id);
        if (!next) return;
        setSettingsOpen(false);
        setSearching(false);
        selectServer(next);
      },
      toggleMute: () => { if (inCall) voice.toggleMute(); },
    };
  });
  useEffect(() => onTrayAction({
    openServer: id => trayActions.current.openServer(id),
    toggleMute: () => trayActions.current.toggleMute(),
  }), []);

  // A click on a message's OS notification opens where it was sent, at that message. A
  // conversation, server or channel the user no longer has only leaves the app open.
  const openNotification = useRef((_target: NotificationTarget) => {});
  useEffect(() => {
    openNotification.current = target => {
      if (target.kind === "dm") {
        if (!dms.conversations.some(c => c.channel.id === target.channelId)) return;
        setSettingsOpen(false);
        setSearching(false);
        setFocusMessage({ channelId: target.channelId, messageId: target.messageId, nonce: Date.now() });
        setDmError("");
        setDmId(target.channelId);
        setDmPane("open");
        show("dms");
        return;
      }
      if (!servers.some(s => s.id === target.serverId)) return;
      if (target.serverId === selected && !channels.some(c => c.id === target.channelId && c.type === "text")) return;
      setSettingsOpen(false);
      setSearching(false);
      setPinsOpen(null);
      setFocusMessage({ channelId: target.channelId, messageId: target.messageId, nonce: Date.now() });
      goToChannel(target.serverId, target.channelId);
    };
  });
  useEffect(() => onNotificationClick(target => openNotification.current(target)), []);

  // Keyboard shortcuts (Configurações → Atalhos). The call ones do nothing outside a call,
  // nor where the button is unavailable.
  const [askingScreen, setAskingScreen] = useState(false);
  const callLive = inCall && voiceState.status === "connected";
  useShortcut("search", () => setSearching(true));
  // Going somewhere closes what is open over the screen first.
  const leaveOverlays = () => { setSettingsOpen(false); setSearching(false); setServersOpen(false); setFilesOpen(false); };
  useShortcut("settings", () => {
    if (settingsOpen) { setSettingsOpen(false); return; }
    leaveOverlays();
    openSettings("overview");
  });
  useShortcut("servers", () => { leaveOverlays(); setServersOpen(true); });
  useShortcut("friends", () => { leaveOverlays(); setDmId(null); show("dms"); });
  useShortcut("mute", () => { if (inCall) voice.toggleMute(); });
  useShortcut("deafen", () => { if (inCall) voice.toggleDeafen(); });
  useShortcut("camera", () => {
    if (!inCall || !voiceState.cameraSupported) return;
    if (voiceState.camera !== "idle") voice.stopCamera();
    else if (callLive) void voice.startCamera();
  });
  useShortcut("screen", () => {
    if (!inCall || !voiceState.screenSupported) return;
    if (voiceState.screen !== "idle") voice.stopScreen();
    else if (callLive) setAskingScreen(true);
  });
  useEffect(() => { if (!inCall) setAskingScreen(false); }, [inCall]);
  useEffect(() => { setParticipants({}); setChannels([]); setChannelId(null); setDiscordOpen(false); setMembersOpen(false); setServerSettingsOpen(false); setLeavingServer(false); }, [selected]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void api.servers(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      // A server joined from the invite page may not be listed yet.
      const all = joinedServer && !result.some(s => s.id === joinedServer.id) ? [...result, joinedServer] : result;
      setServers(all);
      setSelected(current => joinedServer && reload === 0 ? joinedServer.id : all.some(s => s.id === current) ? current : all[0]?.id || null);
    }).catch(cause => { if (!controller.signal.aborted) setError(message(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [reload, joinedServer]);

  useEffect(() => {
    setChannelError("");
    if (!selected) { setChannels([]); setChannelId(null); setChannelLoading(false); return; }
    if (!serverSync) return;
    const controller = new AbortController();
    setChannelLoading(true);
    void api.channels(selected, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setChannels(current => [...result, ...current.filter(c => c.serverId === selected && !result.some(r => r.id === c.id))]);
      const pending = pendingChannel.current;
      pendingChannel.current = null;
      setChannelId(current => pending && result.some(c => c.id === pending) ? pending
        : result.some(c => c.id === current) ? current : (result.find(c => c.type === "text") || result[0])?.id || null);
    }).catch(cause => { if (!controller.signal.aborted) setChannelError(message(cause)); })
      .finally(() => { if (!controller.signal.aborted) setChannelLoading(false); });
    return () => controller.abort();
  }, [selected, channelReload, serverSync]);

  function show(next: View) {
    setView(next);
  }

  function openSettings(page: SettingsPage) {
    setSettingsPage(page);
    setSettingsOpen(true);
  }

  function acceptServer(next: Server) {
    setServers(current => current.some(s => s.id === next.id) ? current : [...current, next]);
    setSelected(next.id);
    show("server");
    setError("");
  }

  function selectServer(next: Server) {
    setFocusMessage(null);
    setSelected(next.id);
    // On a phone, another server starts on its channel list.
    if (next.id !== selected) setPane("list");
    show("server");
  }

  function openChannel(next: Channel) {
    setFocusMessage(null);
    if (next.serverId === selected) setChannelId(next.id);
    setPane("open");
    show("server");
  }

  /** Opens a channel of any of the user's servers. */
  function goToChannel(serverId: string, id: string) {
    if (serverId !== selected) {
      pendingChannel.current = id;
      setSelected(serverId);
    } else setChannelId(id);
    setPane("open");
    show("server");
  }

  /** Opens a server on the channel last open in it (or its first text channel). */
  function openServerFromSearch(next: Server) {
    setFocusMessage(null);
    const last = lastChannels()[next.id];
    if (next.id !== selected) {
      pendingChannel.current = last ?? null;
      setSelected(next.id);
    } else if (last && channels.some(c => c.id === last)) setChannelId(last);
    setPane("open");
    show("server");
  }

  function pickResult(pick: SearchPick) {
    setSettingsOpen(false);
    if (pick.kind === "person") profileMessage(pick.user);
    if (pick.kind === "server") openServerFromSearch(pick.server);
    if (pick.kind === "channel") goToChannel(pick.channel.serverId, pick.channel.id);
    if (pick.kind === "message") {
      setFocusMessage({ channelId: pick.message.channelId, messageId: pick.message.id, nonce: Date.now() });
      goToChannel(pick.message.serverId, pick.message.channelId);
    }
  }

  /** Opens (or starts) the conversation with someone and shows it. */
  async function messagePerson(person: User) {
    // An existing conversation opens without asking the API (POST /dms is rate limited).
    const opened = dms.conversations.find(c => c.user.id === person.id) ?? await dms.open(person.id);
    setDmError("");
    setFocusMessage(null);
    setDmId(opened.channel.id);
    setDmPane("open");
    setSettingsOpen(false);
    show("dms");
  }

  function joinVoice(next: Channel) {
    openChannel(next);
    if (voiceState.channel?.id !== next.id || voiceState.status === "error") void voice.join(next);
  }

  /** Answers a call: opens the caller's room, in whatever server it is, and joins it. */
  function answerRing(ring: IncomingRing) {
    rings.dismiss(ring);
    const room: Channel = channels.find(c => c.id === ring.channelId)
      ?? { id: ring.channelId, serverId: ring.serverId, name: ring.channelName, type: "voice" };
    setSettingsOpen(false);
    setSearching(false);
    goToChannel(ring.serverId, ring.channelId);
    if (voiceState.channel?.id !== room.id || voiceState.status === "error") void voice.join(room);
  }

  function goToVoice() {
    if (inCall && voiceState.channel) {
      if (voiceState.channel.serverId !== selected) {
        pendingChannel.current = voiceState.channel.id;
        setSelected(voiceState.channel.serverId);
      } else setChannelId(voiceState.channel.id);
      setPane("open");
      show("server");
      return;
    }
    const target = voiceChannels.find(c => (participants[c.id] || []).length > 0) || voiceChannels[0];
    if (target) openChannel(target);
  }

  async function logout() {
    setLeaving(true);
    setLogoutError("");
    try { voice.leave(); realtime.client.stop(); await onLogout(); }
    catch (cause) { setLogoutError(message(cause)); realtime.client.start(); }
    finally { setLeaving(false); }
  }

  /** Throws the API's reason (e.g. a server still to hand over) for the dialog to show. */
  async function deleteAccount() {
    // Stopped first, so the API ending this session isn't taken for an expired one.
    realtime.client.stop();
    try { await api.deleteAccount(); }
    catch (cause) { realtime.client.start(); throw cause; }
    voice.leave();
    onAccountDeleted();
  }

  async function deleteChannel(target: Channel) {
    setDeletingChannel({ channel: target, busy: true, error: "" });
    try {
      await api.deleteChannel(target.id);
      setDeletingChannel(null);
      dropChannel(target.id);
    } catch (cause) {
      setDeletingChannel({ channel: target, busy: false, error: message(cause) });
    }
  }

  const closeServerSettings = useCallback(() => setServerSettingsOpen(false), []);
  const loadChannels = useCallback((serverId: string, signal: AbortSignal) => api.channels(serverId, signal), []);
  const managesChannels = !!selfAccess && can(selfAccess, "manageChannels");
  const callDevices = <VoiceDevices voice={voice} state={voiceState} />;
  const visibleProfiles = useMemo(() => ({ ...profiles, [user.id]: user }), [profiles, user]);
  // Stable, so the memoized chat does not redraw when the call or the sidebar changes.
  const readChannel = useStableCallback((messageId: string, remaining: number) => { if (channel) unread.markRead(channel.id, messageId, remaining); });
  const openInvite = useStableCallback((code: string) => setDialog({ kind: "join", code }));
  const onServerJoined = useStableCallback((next: Server) => acceptServer(next));
  const commandContext: CommandContext = {
    server: server ?? null,
    servers,
    canInvite: !!selfAccess && can(selfAccess, "createInvite"),
    canServerSettings: !!selfAccess && settingsPages(selfAccess).length > 0,
    inCall,
    muted: voiceState.muted,
    deafened: voiceState.deafened,
    people: [...dms.conversations.map(c => c.user), ...people].filter((p, i, all) => p.id !== user.id && all.findIndex(o => o.id === p.id) === i),
    copyInvite: async serverId => { await navigator.clipboard.writeText((await api.invite(serverId)).url); },
    openSettings: () => openSettings("overview"),
    openServerSettings: () => setServerSettingsOpen(true),
    messagePerson,
    toggleMute: () => voice.toggleMute(),
    toggleDeafen: () => voice.toggleDeafen(),
    leaveCall: () => voice.hangUp(),
    setStatus: myStatus.choose,
  };
  const search = searching && <SearchResultsHost onClose={() => setSearching(false)} onPick={pickResult}
    servers={servers} serverId={selected} channels={channels} contacts={dms.conversations.map(c => c.user)}
    loadChannels={loadChannels} commands={commandContext} />;

  const viewingRoom = view === "server" && channel?.type === "voice";
  // On the screen of the room the user is talking in (not just any room).
  const viewingCall = viewingRoom && inCall && voiceState.channel?.id === channel?.id;
  const callServerName = servers.find(s => s.id === voiceState.channel?.serverId)?.name;
  const dmsOpen = view === "dms";
  const showDetails = channel?.type === "text" && detailsOpen;
  const showProfile = dmsOpen && !!conversation && profileOpen;
  const panelWidth = showDetails ? detailsWidth : viewingRoom ? roomPanel : null;
  // Without a server there is no list to go back to: the welcome screen shows.
  const serverPane: Pane = server && !loading ? pane : "open";
  const listHidden = compact && serverPane === "list";
  const backToChannels = compact ? <button type="button" className="icon-button back-button" aria-label={t("backToChannels")} title={t("backToChannels")}
    onClick={() => setPane("list")}><ArrowLeft size={20} /></button> : undefined;

  const profileMessage = (person: User) => {
    void messagePerson(person).catch(cause => { setDmError(message(cause)); show("dms"); });
  };

  // Calling people into the room needs to be in one and a role allowing it;
  // who can be called is known for the server on screen (its members), and
  // both are checked again by the API.
  const joinedCall = inCall && voiceState.participants.some(p => p.user.id === user.id);
  const mayCall = !!selfAccess && can(selfAccess, "callMembers");
  const callRoom = joinedCall && mayCall && voiceState.channel?.serverId === selected ? voiceState.channel : null;
  const callAction: CallAction | undefined = callRoom ? {
    roomName: callRoom.name,
    canCall: person => person.id !== user.id
      && members.members.some(m => m.user.id === person.id)
      && !voiceState.participants.some(p => p.user.id === person.id),
    onCall: rings.call,
  } : undefined;

  return <ServerRolesProvider value={rolesValue}><ProfileCardProvider profiles={visibleProfiles} activities={activities} rooms={rooms} selfId={user.id} onMessage={profileMessage} friends={friends} call={callAction}><div className={`${styles.appShell} ${styles.workspaceShell}`}
    style={panelWidth !== null ? { "--panel-width": `${panelWidth}px` } as CSSProperties : undefined}>
    {/* Who is in the room and who speaks, over the game being played. */}
    <GameOverlayHost state={voiceState} voice={voice} />
    {/* In the tray for a while: nothing drawn, so its memory goes back (see useTraySleep). */}
    {!asleep && <>
    <div className={styles.workspaceBody} data-pane={serverPane} inert={dmsOpen} {...SLEEPS_IN_TRAY}>
    {server ? <ChannelSidebar server={server} channels={channels} channelId={channelId} unread={unread.counts}
      participants={participants} voiceState={voiceState} calls={voice} selfId={user.id} loading={channelLoading} error={channelError}
      onSelect={openChannel} onJoin={joinVoice}
      onCreate={managesChannels ? type => setDialog({ kind: "channel", server, channelType: type }) : undefined}
      onEdit={managesChannels ? next => setDialog({ kind: "edit-channel", server, channel: next }) : undefined}
      onDelete={managesChannels ? next => setDeletingChannel({ channel: next, busy: false, error: "" }) : undefined}
      onInvite={selfAccess && can(selfAccess, "createInvite") ? () => setDialog({ kind: "invite", server }) : undefined} onReload={() => setChannelReload(n => n + 1)}
      onSettings={selfAccess && settingsPages(selfAccess).length ? () => setServerSettingsOpen(true) : undefined} /> : <aside className="sidebar">
      <div className="sidebar-title"><h2>{t("yourSpace")}</h2></div>
      <p className="sidebar-status">{loading ? tc("loading") : t("noServersHint")}</p>
    </aside>}

    <div className={`stage ${viewingRoom ? "dark-stage" : ""} ${panelWidth !== null ? "has-panel" : ""}`}>
      {realtime.status !== "connected" && !loading && <p className={styles.connectionBanner} role="status"><WifiOff size={15} />{realtime.status === "reconnecting" ? t("reconnecting") : t("connecting")}</p>}
      {notice && <p className={styles.noticeBanner} role="status">{notice}<button type="button" className="icon-button small" aria-label={t("closeNotice")} onClick={() => setNotice("")}><X size={15} /></button></p>}
      {error && <div className={styles.workspaceError}><p className="error-banner" role="alert">{error}</p><button className="button secondary" onClick={() => setReload(n => n + 1)} disabled={loading}>{tc("retry")}</button></div>}

      {loading ? <div className="empty-state" role="status"><RefreshCw size={30} className="spin" /><h1>{t("loadingServers")}</h1></div> : server ? (
        channelError && !channel ? <div className="empty-state"><p role="alert">{channelError}</p><button className="button secondary" onClick={() => setChannelReload(n => n + 1)}>{tc("retry")}</button></div>
        : channelLoading && !channel ? <div className="empty-state" role="status">{t("loadingChannels")}</div>
        : channel?.type === "text" ? <main className="channel-main"><ChannelHeader channel={channel} memberCount={members.members.length}
          tab={pinsOpen === channel.id ? "pins" : "chat"} onTab={tab => setPinsOpen(tab === "pins" ? channel.id : null)} pinCount={pins.pins.length}
          detailsOpen={detailsOpen} onDetails={() => setDetailsOpen(open => !open)} back={backToChannels} />
          {pinsOpen === channel.id ? <PinnedMessages channel={channel} pins={pins} self={user}
            onJump={messageId => { setFocusMessage({ channelId: channel.id, messageId, nonce: Date.now() }); setPinsOpen(null); }} />
          : <TextChannel key={`${channel.id}:${focusMessage?.channelId === channel.id ? focusMessage.nonce : ""}`} channel={channel} realtime={realtime.client} revision={serverSync} self={user}
          members={people} focusId={focusMessage?.channelId === channel.id ? focusMessage.messageId : undefined} readState={unread.loaded ? unread.reads[channel.id] ?? null : undefined}
          covered={dmsOpen || listHidden} servers={servers} onJoined={onServerJoined} onInviteOpen={openInvite}
          onRead={readChannel} />}
          {showDetails && <ChannelDetails user={user} selfStatus={myStatus.status} members={members} voiceChannels={voiceChannels} participants={participants}
            voiceState={voiceState} onShowMembers={() => setMembersOpen(true)} width={detailsWidth} onResize={setDetailsWidth} onClose={() => setDetailsOpen(false)} />}
        </main>
        : channel?.type === "voice" ? <VoiceChannel channel={channel} voice={voice} state={voiceState} online={realtime.status === "connected"} pip={pip.active}
          realtime={realtime.client} revision={serverSync} self={user} members={people} rooms={voiceChannels} onPanel={setRoomPanel} back={backToChannels}
          onBack={() => { const text = channels.find(c => c.type === "text"); if (text) openChannel(text); }}
          participants={voiceState.channel?.id === channel.id && inCall ? voiceState.participants : participants[channel.id] || []} />
        : <div className="empty-state">
          <span className="empty-icon"><MessageSquareText size={34} /></span>
          <h2>{t("welcomeServer", { name: server.name })}</h2>
          <p>{server.description || t("emptyServerHint")}</p>
          {managesChannels && <button className="button primary" onClick={() => setDialog({ kind: "channel", server })}><Plus size={16} />{t("createFirstChannel")}</button>}
        </div>
      ) : <div className={`empty-state ${styles.welcomeState}`}>
        <span className="eyebrow">{t("welcomeEyebrow")}</span>
        <h1>{t("welcomeTitle")}</h1>
        <p>{t("welcomeText")}</p>
        <div className="button-row"><button className="button primary large" onClick={() => setDialog({ kind: "create" })}><Plus size={18} />{t("createMyServer")}</button><button className="button secondary large" onClick={() => setDialog({ kind: "join" })}><LogIn size={18} />{t("haveInvite")}</button></div>
      </div>}
    </div>
    </div>

    {dmsOpen && <ServerRolesProvider value={null}><div className={`${styles.dmBackdrop} ${dmExpanded ? styles.expanded : ""}`} {...SLEEPS_IN_TRAY} onClick={event => { if (event.target === event.currentTarget) show("server"); }}>
      <div className={styles.dmDialog} data-pane={dmPane} role="dialog" aria-modal="true" aria-label={t("directMessages")} ref={dmDialog} tabIndex={-1}
        onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); show("server"); } }}>
        <DirectMessagesSidebar conversations={dms.conversations} selectedId={dmId} selfId={user.id} unread={unread.counts} presence={presence}
          friendsOpen={!dmId} requests={friends.incoming.length} loading={dms.loading}
          error={dmError || dms.error} onSelect={next => { setDmError(""); setFocusMessage(null); setDmId(next.channel.id); setDmPane("open"); }} onFriends={() => { setDmError(""); setDmId(null); setDmPane("open"); }}
          onNew={() => setNewDm(true)} onRetry={() => { setDmError(""); dms.retry(); }} />
        <div className={styles.dmStage}>
          {compact && <button type="button" className={`icon-button ${styles.dmBack}`} aria-label={t("backToConversations")} title={t("backToConversations")}
            onClick={() => setDmPane("list")}><ArrowLeft size={18} /></button>}
          {dmId
            ? <DirectMessages conversation={conversation} realtime={realtime.client} revision={accountSync} self={user}
              focusId={focusMessage?.channelId === dmId ? focusMessage.messageId : undefined} focusKey={focusMessage?.nonce}
              servers={servers} onJoined={acceptServer} onInviteOpen={code => setDialog({ kind: "join", code })}
              readState={conversation && unread.loaded ? unread.reads[conversation.channel.id] ?? null : undefined}
              onRead={unread.markRead} onNew={() => setNewDm(true)} covered={compact && dmPane === "list"} profileOpen={profileOpen} onProfile={() => setProfileOpen(open => !open)} />
            : <FriendsPage friends={friends} selfId={user.id} onMessage={messagePerson} />}
          <button type="button" className={`icon-button ${styles.dmClose}`} aria-label={t("closeMessages")} title={t("closeMessages")} onClick={() => show("server")}><X size={18} /></button>
          <button type="button" className={`icon-button ${styles.dmExpand}`} aria-pressed={dmExpanded}
            aria-label={dmExpanded ? t("restoreWindow") : t("expandWindow")} title={dmExpanded ? t("restoreWindow") : t("expandWindow")}
            onClick={() => setDmExpanded(expanded => !expanded)}>{dmExpanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}</button>
        </div>
        {showProfile && conversation && <DirectProfilePanel key={conversation.user.id} user={visibleProfiles[conversation.user.id] || conversation.user}
          friendship={friendshipWith(friends, conversation.user.id)} status={presence[conversation.user.id]}
          onAddFriend={() => friendshipWith(friends, conversation.user.id) === "incoming" ? friends.accept(conversation.user.id) : friends.add(conversation.user.id)} />}
      </div>
    </div></ServerRolesProvider>}

      <div className={styles.barDock} {...SLEEPS_IN_TRAY}>
        <CallStatus voice={voice} state={voiceState} serverName={callServerName} viewing={viewingCall} onOpen={goToVoice} />
        <AppBar user={user} status={myStatus.status} chosenStatus={myStatus.chosen} onStatus={myStatus.choose} servers={servers} server={server} view={view} voice={voice} voiceState={voiceState}
          viewingCall={viewingCall} onOpenCall={goToVoice} dmUnread={unread.dmUnread} onSelectServer={selectServer}
          onCreateServer={() => setDialog({ kind: "create" })} onJoinServer={() => setDialog({ kind: "join" })}
          onManageServers={() => setServersOpen(true)} onLeaveServer={() => setLeavingServer(true)}
          onDms={() => { if (view !== "dms") setDmPane("list"); show(view === "dms" ? "server" : "dms"); }} onVoice={goToVoice} compact={compact}
          onSettings={() => openSettings("overview")} onVoiceSettings={() => openSettings("voice")} onSearch={() => setSearching(true)} onFiles={() => setFilesOpen(true)}
          onAskScreen={() => setAskingScreen(true)} />
      </div>
    </>}
    {askingScreen && <ScreenAskDialog voice={voice} state={voiceState} onClose={() => setAskingScreen(false)} />}
    {serverSettingsOpen && server && <Suspense fallback={null}><ServerSettings server={server} members={members.members} onClose={closeServerSettings}
      onDiscord={server.ownerId === user.id ? () => { setServerSettingsOpen(false); setDiscordOpen(true); } : undefined} /></Suspense>}
    {leavingServer && server && <LeaveServerDialog key={server.id} server={server} self={user} members={members.members} voice={voice} voiceState={voiceState}
      onClose={() => setLeavingServer(false)}
      onLeft={() => { setLeavingServer(false); removeServer(server.id, t("serverLeft", { name: server.name })); }} />}
    {membersOpen && server && <MembersDialog server={server} self={user} selfStatus={myStatus.status} members={members.members}
      rooms={rooms} onClose={() => setMembersOpen(false)} />}

    {settingsOpen && <Suspense fallback={null}><Settings user={user} page={settingsPage} onPage={setSettingsPage} onClose={() => setSettingsOpen(false)} onLogout={() => void logout()} onDeleteAccount={deleteAccount}
      leaving={leaving} error={logoutError} inCall={inCall} callDevices={callDevices} onUserChange={onUserChange} realtime={realtime.client}
      voice={voice} voiceState={voiceState} /></Suspense>}
    {search}
    {serversOpen && <ServersDialog servers={servers} currentId={view === "server" ? server?.id : undefined}
      callServerId={inCall ? voiceState.channel?.serverId ?? undefined : undefined} unread={unread.serverUnread} onClose={() => setServersOpen(false)}
      onOpen={selectServer} onCreate={() => setDialog({ kind: "create" })} onJoin={() => setDialog({ kind: "join" })}
      onImport={() => setDialog({ kind: "create", step: "discord" })} />}
    {filesOpen && <Suspense fallback={null}><FilesDrawer onClose={() => setFilesOpen(false)} /></Suspense>}
    {newDm && <NewMessageDialog selfId={user.id} onClose={() => setNewDm(false)} onPick={async person => { await messagePerson(person); setNewDm(false); }} />}
    {discordOpen && server && <Suspense fallback={null}><DiscordImportDialog server={server} realtime={realtime.client} onClose={() => setDiscordOpen(false)}
      onOpenChannel={id => { setDiscordOpen(false); goToChannel(server.id, id); }} /></Suspense>}
    {onboarding && <DiscordOnboarding account={onboarding} user={user} realtime={realtime.client} onServer={acceptServer} onUserChange={onUserChange}
      onOpen={id => { setSelected(id); show("server"); }} onDone={() => setOnboarding(null)} />}
    {dialog && !loading && <ServerDialog mode={dialog} realtime={realtime.client} onClose={() => setDialog(null)} onServer={acceptServer}
      friends={friends.friends} memberIds={dialog.kind === "invite" && dialog.server.id === selected ? members.members.map(member => member.user.id) : []}
      onInviteFriend={async (person, url) => {
        const conversation = dms.conversations.find(dm => dm.user.id === person.id) ?? await dms.open(person.id);
        await api.sendMessage(conversation.channel.id, crypto.randomUUID(), url);
      }}
      onOpenServer={id => { setSelected(id); show("server"); }} onChannel={next => {
      if (next.serverId !== selected) return;
      setChannels(current => current.some(c => c.id === next.id) ? current.map(c => c.id === next.id ? { ...c, ...next } : c) : [...current, next]);
      // A new channel opens; a renamed one stays where the user is.
      if (dialog.kind === "channel") setChannelId(next.id);
    }} />}
    {deletingChannel && <DeleteChannelDialog channel={deletingChannel.channel} busy={deletingChannel.busy} error={deletingChannel.error}
      onConfirm={() => void deleteChannel(deletingChannel.channel)} onClose={() => setDeletingChannel(null)} />}
    {pip.active && pip.screen && <PipView voice={voice} state={voiceState} screen={pip.screen} />}
    <IncomingCall rings={rings.incoming} onAccept={answerRing} onDecline={rings.decline} />
    <RingNoticeToast notice={rings.notice} />
  </div></ProfileCardProvider></ServerRolesProvider>;
}

/** The search dialog, inside the profile card host so people results open their card. */
function SearchResultsHost({ onClose, onPick, ...props }: Parameters<typeof SearchDialogType>[0]) {
  const openProfile = useProfileCard();
  // Focus returns where it was, which also anchors a person's profile card.
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : document.body);
  return <Suspense fallback={null}><SearchDialog {...props} onClose={() => { onClose(); opener.focus(); }} onPick={pick => {
    if (pick.kind === "profile") openProfile(pick.user, opener);
    else onPick(pick);
  }} /></Suspense>;
}
