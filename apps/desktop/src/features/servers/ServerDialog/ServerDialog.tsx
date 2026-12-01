import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Check, ChevronRight, Copy, ExternalLink, LinkIcon, MessageSquareText, PenLine, Plus, Search, Volume2, X } from "lucide-react";
import type { Channel, DiscordStatus, Friend, Invite, InviteLifetime, Server, User } from "@noxxie/shared";
import { api, message, parseInvite } from "@/lib/api";
import { openExternal } from "@/lib/external";
import type { Realtime } from "@/lib/realtime";
import { DiscordGuildPicker } from "@/features/discord/DiscordGuildPicker";
import { DEFAULT_INVITE_LIFETIME, expiresIn, INVITE_LIFETIMES, INVITE_MAX_USES, usesLimit } from "@/lib/invites";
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
      setError("Não foi possível copiar automaticamente. Selecione e copie o link abaixo.");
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
    create: sharing ? "Convide seus amigos" : importing ? "Importar do Discord" : "Crie seu servidor",
    join: "Entrar em um servidor",
    invite: `Convidar pessoas para ${mode.kind === "invite" ? mode.server.name : ""}`,
    channel: "Criar canal",
    "edit-channel": "Editar canal",
  }[mode.kind];
  // Creating or renaming a channel: the same name field.
  const naming = mode.kind === "channel" || mode.kind === "edit-channel";

  return <dialog ref={ref} className="action-dialog" aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><h2 id="dialog-title">{title}</h2><button type="button" className="icon-button" aria-label="Fechar" disabled={busy} onClick={onClose}><X size={20} /></button></div>

    {mode.kind === "invite" && <>
       <div className="search-field"><Search size={16} /><label className="sr-only" htmlFor="friend-search">Buscar amigos</label>
         <input id="friend-search" className="search-input" maxLength={100} placeholder="Buscar amigos" value={friendQuery} onChange={event => setFriendQuery(event.target.value)} /></div>
       {(() => {
         const available = friends.filter(friend => !memberIds.includes(friend.user.id) && friend.user.name.toLocaleLowerCase("pt-BR").includes(friendQuery.trim().toLocaleLowerCase("pt-BR")));
         return available.length ? <ul className={styles.friendResults} aria-label="Amigos para convidar">{available.map(({ user }) =>
           <li key={user.id}><Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="sm" /><span>{user.name}</span>
             <button type="button" className="button secondary small" disabled={!!sendingTo || sentTo.includes(user.id) || !onInviteFriend}
               onClick={() => void sendToFriend(user)}>{sentTo.includes(user.id) ? "Enviado" : sendingTo === user.id ? "Enviando…" : "Convidar"}</button>
           </li>)}</ul> : <p className="dialog-empty">{friends.length ? "Nenhum amigo disponível para convidar." : "Você ainda não tem amigos para convidar."}</p>;
       })()}
      <hr />
      {!invite && <form onSubmit={submit} className="stack-form">
        <h3 className="eyebrow">Ou crie um link de convite</h3>
        <div className="field-grid">
          <div className="field"><label htmlFor="invite-expiry">Expira em</label><select id="invite-expiry" value={lifetime} disabled={busy} onChange={event => setLifetime(event.target.value as InviteLifetime)}>
            {INVITE_LIFETIMES.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></div>
          <div className="field"><label htmlFor="invite-uses">Limite de usos</label><select id="invite-uses" value={maxUses ?? ""} disabled={busy} onChange={event => setMaxUses(event.target.value ? Number(event.target.value) : null)}>
            {INVITE_MAX_USES.map(option => <option key={option.label} value={option.value ?? ""}>{option.label}</option>)}</select></div>
        </div>
        <Switch id="invite-temporary" disabled checked={false} label="Membro temporário" description="Sai do servidor ao desconectar" />
        <p className="field-help"><SoonTag /> Membro temporário ainda não está disponível.</p>
        <button className="button primary full large" disabled={busy}><LinkIcon size={16} />{busy ? "Criando…" : "Criar link de convite"}</button>
      </form>}
    </>}

    {sharing ? <div className="stack-form">
      {mode.kind === "create" && <p>Compartilhe este link para entrar em <strong>{invite.server.name}</strong>.</p>}
      <div className="field"><label htmlFor="invite-link">{mode.kind === "invite" ? "Seu link de convite" : "Link de convite"}</label>
        <div className="inline-form"><input id="invite-link" readOnly value={invite.url} onFocus={e => e.target.select()} /><button className="button primary" onClick={() => void copy()}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? "Link copiado!" : "Copiar link"}</button></div>
        <small>O link {expiresIn(invite.expiresAt)} e {usesLimit(invite.maxUses)}. Quem receber pode abrir no navegador ou colar em “Entrar com convite”. Veja e revogue seus convites nas configurações do servidor.</small>
      </div>
      <button className="button secondary full" onClick={onClose}>Concluir</button>
    </div> : mode.kind === "invite" ? null : choosing ? <div className="stack-form">
      <p className="lede">Um lugar para sua comunidade. Comece do zero ou traga um servidor que você já tem no Discord.</p>
      <div className={styles.createChoices}>
        <button type="button" className={styles.createChoice} onClick={() => setStep("name")}>
          <span className={styles.createChoiceIcon}><PenLine size={20} /></span>
          <span className={styles.createChoiceText}><strong>Criar do zero</strong><small>Você só precisa de um nome.</small></span>
          <ChevronRight size={18} />
        </button>
        {discord?.enabled !== false && <button type="button" className={styles.createChoice} onClick={() => setStep("discord")}>
          <span className={`${styles.createChoiceIcon} discord`}><DiscordMark size={20} /></span>
          <span className={styles.createChoiceText}><strong>Importar do Discord</strong><small>Nome, ícone e canais de um servidor que você gerencia.</small></span>
          <ChevronRight size={18} />
        </button>}
      </div>
    </div> : importing ? <div className="stack-form">
      <button type="button" className="link-button subtle" onClick={() => setStep("choose")}><ArrowLeft size={16} />Voltar</button>
      {!discord && <p className="muted" role="status">Carregando…</p>}
      {discord && !account && <>
        <p className="lede">Conecte sua conta do Discord para ver os servidores que você gerencia.</p>
        {linking && <p className="notice" role="status">Conclua a autorização no navegador e volte para cá.</p>}
        <button type="button" className="button primary full large discord-button" onClick={() => void linkDiscord()}><ExternalLink size={16} />Conectar conta do Discord</button>
      </>}
      {account && account.canListGuilds === false && <>
        <p className="lede">Sua conta do Discord foi conectada antes da importação de servidores existir. Reconecte para dar acesso à lista dos seus servidores.</p>
        <button type="button" className="button primary full large discord-button" onClick={() => void linkDiscord()}><ExternalLink size={16} />Reconectar o Discord</button>
      </>}
      {account && account.canListGuilds !== false && <DiscordGuildPicker realtime={realtime} onServer={onServer} onOpen={id => { onOpenServer?.(id); onClose(); }} />}
    </div> : <form onSubmit={submit} className="stack-form">
      {mode.kind === "create" && <button type="button" className="link-button subtle" onClick={() => setStep("choose")}><ArrowLeft size={16} />Voltar</button>}
      <p className="lede">{mode.kind === "create" ? "Dê um nome ao seu servidor para começar." : mode.kind === "channel" ? `Um novo assunto para ${mode.server.name}.`
        : mode.kind === "edit-channel" ? `O novo nome aparece para todo mundo em ${mode.server.name}.` : "Cole o link que você recebeu de um amigo."}</p>
      {mode.kind === "channel" && <fieldset className={styles.channelType}><legend className="field-label">Tipo de canal</legend>
        <label className={channelType === "text" ? "checked" : ""}><input type="radio" name="channel-type" value="text" checked={channelType === "text"} disabled={busy} onChange={() => setChannelType("text")} /><MessageSquareText size={18} />Texto</label>
        <label className={channelType === "voice" ? "checked" : ""}><input type="radio" name="channel-type" value="voice" checked={channelType === "voice"} disabled={busy} onChange={() => setChannelType("voice")} /><Volume2 size={18} />Voz</label>
      </fieldset>}
      <div className="field">
        <label htmlFor="dialog-value">{mode.kind === "join" ? "Link ou código do convite" : naming ? "Nome do canal" : "Nome do servidor"}</label>
        <input autoFocus id="dialog-value" required disabled={busy} maxLength={mode.kind === "join" ? 2048 : naming ? 64 : 100}
          placeholder={naming ? "geral" : mode.kind === "create" ? "Meu servidor" : "https://…/?invite=…"}
          value={value} onChange={e => { setValue(e.target.value); if (mode.kind === "join") setInvite(null); }} />
        {naming && <small>Letras, números, hífens e sublinhados. O nome será salvo em minúsculas.</small>}
      </div>
      {mode.kind === "join" && invite && <div className={styles.invitePreview}><Avatar name={invite.server.name} src={invite.server.icon} size="lg" square /><div><small>Você foi convidado para</small><strong>{invite.server.name}</strong></div></div>}
      <button className="button primary full large" disabled={busy || !value.trim()}>{mode.kind === "join" ? null : mode.kind === "edit-channel" ? <Check size={16} /> : <Plus size={16} />}{busy ? "Aguarde…" : mode.kind === "create" ? "Criar servidor" : mode.kind === "channel" ? "Criar canal" : mode.kind === "edit-channel" ? "Salvar" : invite ? "Aceitar convite" : "Ver convite"}</button>
    </form>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </dialog>;
}
