import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Check, ChevronRight, Copy, ExternalLink, LinkIcon, MessageSquareText, PenLine, Plus, Search, Volume2, X } from "lucide-react";
import type { Channel, DiscordStatus, Friend, Invite, InviteLifetime, Server, User } from "@noxxie/shared";
import { api, message, parseInvite } from "@/lib/api";
import { openExternal } from "@/lib/external";
import type { Realtime } from "@/lib/realtime";
import { DiscordGuildPicker } from "@/features/discord/DiscordGuildPicker";
import { DEFAULT_INVITE_LIFETIME, expiresIn, INVITE_LIFETIMES, INVITE_MAX_USES, usesLimit } from "@/lib/invites";
import { lower, useT } from "@/i18n";
import { common } from "@/locales/common";
import { servers } from "@/locales/servers";
import { Avatar, DiscordMark, SoonTag, Switch } from "@/shared/ui";
import styles from "./ServerDialog.module.css";

/** Creating a server: choosing how, naming it, or importing it from Discord. */
export type CreateStep = "choose" | "name" | "discord";

export type DialogMode =
  | { kind: "create"; step?: CreateStep }
  | { kind: "join"; code?: string }
  | { kind: "invite"; server: Server }
  | { kind: "channel"; server: Server; channelType?: Channel["type"] }
  /** Renaming a text or voice channel. */
  | { kind: "edit-channel"; server: Server; channel: Channel };

export function ServerDialog({ mode, onClose, onServer, onChannel, onOpenServer, realtime, friends = [], memberIds = [], onInviteFriend }: {
  mode: DialogMode;
  onClose: () => void;
  onServer: (server: Server) => void;
  onChannel: (channel: Channel) => void;
  /** Opens one of the user's servers (e.g. one imported earlier). */
  onOpenServer?: (serverId: string) => void;
  realtime?: Realtime;
  friends?: Friend[];
  memberIds?: string[];
  onInviteFriend?: (user: User, url: string) => Promise<void>;
}) {
  const t = useT(servers);
  const ref = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(mode.kind === "join" ? mode.code || "" : mode.kind === "edit-channel" ? mode.channel.name : "");
  const [invite, setInvite] = useState<Invite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [channelType, setChannelType] = useState<Channel["type"]>(mode.kind === "channel" ? mode.channelType || "text" : "text");
  const [step, setStep] = useState<CreateStep>(mode.kind === "create" ? mode.step || "choose" : "choose");
  const [discord, setDiscord] = useState<DiscordStatus | null>(null);
  const [linking, setLinking] = useState(false);
  const [friendQuery, setFriendQuery] = useState("");
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string[]>([]);
  const [lifetime, setLifetime] = useState<InviteLifetime>(DEFAULT_INVITE_LIFETIME);
  const [maxUses, setMaxUses] = useState<number | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const loadDiscord = useCallback(() => api.discord().then(setDiscord).catch(() => setDiscord(null)), []);
  useEffect(() => { if (mode.kind === "create") void loadDiscord(); }, [mode.kind, loadDiscord]);
  // Back from linking the account in the browser.
  useEffect(() => {
    if (!linking) return;
    const refresh = () => void loadDiscord();
    window.addEventListener("focus", refresh);
    const stop = realtime?.onEvent(event => { if (event.type === "discord.updated" && !event.serverId) void loadDiscord(); });
    return () => { window.removeEventListener("focus", refresh); stop?.(); };
  }, [linking, realtime, loadDiscord]);

  async function linkDiscord() {
    setError("");
    try {
      await openExternal((await api.linkDiscord()).url);
      setLinking(true);
    } catch (cause) {
      setError(message(cause));
    }
  }

  useEffect(() => {
    if (!(mode.kind === "join" && mode.code)) return;
    let disposed = false;
    setBusy(true);
    void Promise.resolve().then(() => api.previewInvite(parseInvite(mode.code || ""))).then(result => {
      if (!disposed) setInvite(result);
    }).catch(cause => {
      if (!disposed) setError(message(cause));
    }).finally(() => { if (!disposed) setBusy(false); });
    return () => { disposed = true; };
  }, [mode]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (mode.kind === "create") {
        const result = await api.createServer(value.trim());
        setInvite(result);
        onServer(result.server);
      } else if (mode.kind === "channel") {
        onChannel(await api.createChannel(mode.server.id, value.trim(), channelType));
        onClose();
      } else if (mode.kind === "edit-channel") {
        if (value.trim() !== mode.channel.name) onChannel(await api.renameChannel(mode.channel.id, value.trim()));
        onClose();
      } else if (mode.kind === "invite") {
        const created = await api.createInvite(mode.server.id, { expiresIn: lifetime, maxUses });
        setInvite({ code: created.code, url: created.url, expiresAt: created.expiresAt, maxUses: created.maxUses, uses: created.uses, server: mode.server });
      } else if (mode.kind === "join") {
        const code = parseInvite(value);
        if (!invite || invite.code.toLowerCase() !== code.toLowerCase()) {
          setInvite(await api.previewInvite(code));
        } else {
          onServer(await api.join(code));
          onClose();
        }
      }
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(invite!.url);
      setCopied(true);
      setError("");
    } catch {
      setError(t("copyFailed"));
    }
  }

  async function sendToFriend(person: User) {
    if (!onInviteFriend || sendingTo) return;
    setSendingTo(person.id);
    setError("");
    try {
      const link = invite ?? await api.invite(mode.kind === "invite" ? mode.server.id : "");
      setInvite(link);
      await onInviteFriend(person, link.url);
      setSentTo(current => [...current, person.id]);
    } catch (cause) { setError(message(cause)); }
    finally { setSendingTo(null); }
  }

  const sharing = !!invite && (mode.kind === "create" || mode.kind === "invite");
  const importing = mode.kind === "create" && step === "discord";
  const choosing = mode.kind === "create" && step === "choose" && !sharing;
  const account = discord?.account;
  const title = {
    create: sharing ? t("titleInviteFriends") : importing ? t("importDiscord") : t("titleCreate"),
    join: t("titleJoin"),
    invite: t("titleInvite", { server: mode.kind === "invite" ? mode.server.name : "" }),
    channel: t("createChannel"),
    "edit-channel": t("titleEditChannel"),
  }[mode.kind];
  // Creating or renaming a channel: the same name field.
  const naming = mode.kind === "channel" || mode.kind === "edit-channel";

  return <dialog ref={ref} className="action-dialog" aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><h2 id="dialog-title">{title}</h2><button type="button" className="icon-button" aria-label={common.t("close")} disabled={busy} onClick={onClose}><X size={20} /></button></div>

    {mode.kind === "invite" && <>
       <div className="search-field"><Search size={16} /><label className="sr-only" htmlFor="friend-search">{t("searchFriends")}</label>
         <input id="friend-search" className="search-input" maxLength={100} placeholder={t("searchFriends")} value={friendQuery} onChange={event => setFriendQuery(event.target.value)} /></div>
       {(() => {
         const available = friends.filter(friend => !memberIds.includes(friend.user.id) && lower(friend.user.name).includes(lower(friendQuery.trim())));
         return available.length ? <ul className={styles.friendResults} aria-label={t("friendsToInvite")}>{available.map(({ user }) =>
           <li key={user.id}><Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="sm" /><span>{user.name}</span>
             <button type="button" className="button secondary small" disabled={!!sendingTo || sentTo.includes(user.id) || !onInviteFriend}
               onClick={() => void sendToFriend(user)}>{sentTo.includes(user.id) ? t("sent") : sendingTo === user.id ? t("sending") : t("invite")}</button>
           </li>)}</ul> : <p className="dialog-empty">{friends.length ? t("noFriendsAvailable") : t("noFriendsYet")}</p>;
       })()}
      <hr />
      {!invite && <form onSubmit={submit} className="stack-form">
        <h3 className="eyebrow">{t("orCreateLink")}</h3>
        <div className="field-grid">
          <div className="field"><label htmlFor="invite-expiry">{t("expiresIn")}</label><select id="invite-expiry" value={lifetime} disabled={busy} onChange={event => setLifetime(event.target.value as InviteLifetime)}>
            {INVITE_LIFETIMES.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></div>
          <div className="field"><label htmlFor="invite-uses">{t("usesLimit")}</label><select id="invite-uses" value={maxUses ?? ""} disabled={busy} onChange={event => setMaxUses(event.target.value ? Number(event.target.value) : null)}>
            {INVITE_MAX_USES.map(option => <option key={option.value ?? "none"} value={option.value ?? ""}>{option.label}</option>)}</select></div>
        </div>
        <Switch id="invite-temporary" disabled checked={false} label={t("temporaryMember")} description={t("temporaryMemberDescription")} />
        <p className="field-help"><SoonTag /> {t("temporaryMemberSoon")}</p>
        <button className="button primary full large" disabled={busy}><LinkIcon size={16} />{busy ? t("creating") : t("createInviteLink")}</button>
      </form>}
    </>}

    {sharing ? <div className="stack-form">
      {mode.kind === "create" && <p>{t.rich("shareLink", { server: <strong>{invite.server.name}</strong> })}</p>}
      <div className="field"><label htmlFor="invite-link">{mode.kind === "invite" ? t("yourInviteLink") : t("inviteLink")}</label>
        <div className="inline-form"><input id="invite-link" readOnly value={invite.url} onFocus={e => e.target.select()} /><button className="button primary" onClick={() => void copy()}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? t("linkCopied") : t("copyLink")}</button></div>
        <small>{t("inviteShareHelp", { expiry: expiresIn(invite.expiresAt), limit: usesLimit(invite.maxUses) })}</small>
      </div>
      <button className="button secondary full" onClick={onClose}>{common.t("done")}</button>
    </div> : mode.kind === "invite" ? null : choosing ? <div className="stack-form">
      <p className="lede">{t("createLede")}</p>
      <div className={styles.createChoices}>
        <button type="button" className={styles.createChoice} onClick={() => setStep("name")}>
          <span className={styles.createChoiceIcon}><PenLine size={20} /></span>
          <span className={styles.createChoiceText}><strong>{t("fromScratch")}</strong><small>{t("fromScratchHint")}</small></span>
          <ChevronRight size={18} />
        </button>
        {discord?.enabled !== false && <button type="button" className={styles.createChoice} onClick={() => setStep("discord")}>
          <span className={`${styles.createChoiceIcon} discord`}><DiscordMark size={20} /></span>
          <span className={styles.createChoiceText}><strong>{t("importDiscord")}</strong><small>{t("importDiscordHint")}</small></span>
          <ChevronRight size={18} />
        </button>}
      </div>
    </div> : importing ? <div className="stack-form">
      <button type="button" className="link-button subtle" onClick={() => setStep("choose")}><ArrowLeft size={16} />{common.t("back")}</button>
      {!discord && <p className="muted" role="status">{common.t("loading")}</p>}
      {discord && !account && <>
        <p className="lede">{t("connectDiscordLede")}</p>
        {linking && <p className="notice" role="status">{t("finishInBrowser")}</p>}
        <button type="button" className="button primary full large discord-button" onClick={() => void linkDiscord()}><ExternalLink size={16} />{t("connectDiscord")}</button>
      </>}
      {account && account.canListGuilds === false && <>
        <p className="lede">{t("reconnectDiscordLede")}</p>
        <button type="button" className="button primary full large discord-button" onClick={() => void linkDiscord()}><ExternalLink size={16} />{t("reconnectDiscord")}</button>
      </>}
      {account && account.canListGuilds !== false && <DiscordGuildPicker realtime={realtime} onServer={onServer} onOpen={id => { onOpenServer?.(id); onClose(); }} />}
    </div> : <form onSubmit={submit} className="stack-form">
      {mode.kind === "create" && <button type="button" className="link-button subtle" onClick={() => setStep("choose")}><ArrowLeft size={16} />{common.t("back")}</button>}
      <p className="lede">{mode.kind === "create" ? t("nameServerLede") : mode.kind === "channel" ? t("newChannelLede", { server: mode.server.name })
        : mode.kind === "edit-channel" ? t("renameChannelLede", { server: mode.server.name }) : t("joinLede")}</p>
      {mode.kind === "channel" && <fieldset className={styles.channelType}><legend className="field-label">{t("channelType")}</legend>
        <label className={channelType === "text" ? "checked" : ""}><input type="radio" name="channel-type" value="text" checked={channelType === "text"} disabled={busy} onChange={() => setChannelType("text")} /><MessageSquareText size={18} />{t("textChannel")}</label>
        <label className={channelType === "voice" ? "checked" : ""}><input type="radio" name="channel-type" value="voice" checked={channelType === "voice"} disabled={busy} onChange={() => setChannelType("voice")} /><Volume2 size={18} />{t("voiceChannel")}</label>
      </fieldset>}
      <div className="field">
        <label htmlFor="dialog-value">{mode.kind === "join" ? t("inviteCodeLabel") : naming ? t("channelName") : t("serverName")}</label>
        <input autoFocus id="dialog-value" required disabled={busy} maxLength={mode.kind === "join" ? 2048 : naming ? 64 : 100}
          placeholder={naming ? t("channelNamePlaceholder") : mode.kind === "create" ? t("serverNamePlaceholder") : "https://…/?invite=…"}
          value={value} onChange={e => { setValue(e.target.value); if (mode.kind === "join") setInvite(null); }} />
        {naming && <small>{t("channelNameHelp")}</small>}
      </div>
      {mode.kind === "join" && invite && <div className={styles.invitePreview}><Avatar name={invite.server.name} src={invite.server.icon} size="lg" square /><div><small>{t("invitedTo")}</small><strong>{invite.server.name}</strong></div></div>}
      <button className="button primary full large" disabled={busy || !value.trim()}>{mode.kind === "join" ? null : mode.kind === "edit-channel" ? <Check size={16} /> : <Plus size={16} />}{busy ? t("wait") : mode.kind === "create" ? t("createServer") : mode.kind === "channel" ? t("createChannel") : mode.kind === "edit-channel" ? common.t("save") : invite ? t("acceptInvite") : t("viewInvite")}</button>
    </form>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </dialog>;
}
