import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, Hash, Import, RefreshCw, X } from "lucide-react";
import type { DiscordImport, DiscordServer, Server } from "@noxxie/shared";
import { useT } from "@/i18n";
import { api, message } from "@/lib/api";
import { openExternal } from "@/lib/external";
import type { Realtime } from "@/lib/realtime";
import { common } from "@/locales/common";
import { discord } from "@/locales/discord";
import { Avatar } from "@/shared/ui";
import styles from "./DiscordImportDialog.module.css";

const count = (n: number) => discord.t("messageCount", { count: n });

/** Human status of an import, in the current language. */
export function importStatus(item: DiscordImport): { text: string; tone: "busy" | "ok" | "error" } {
  if (item.status === "error") return { text: item.error || discord.t("importFailed"), tone: "error" };
  if (item.phase === "history") {
    return item.status === "running" || item.imported > 0
      ? { text: discord.t("importingHistory", { messages: count(item.imported) }), tone: "busy" }
      : { text: discord.t("queued"), tone: "busy" };
  }
  return { text: discord.t("importedMessages", { messages: count(item.imported) }), tone: "ok" };
}

/** Replaces an import wherever it appears in the server view. */
function withImport(view: DiscordServer, item: DiscordImport): DiscordServer {
  return {
    ...view,
    imports: view.imports.some(i => i.channelId === item.channelId)
      ? view.imports.map(i => i.channelId === item.channelId ? item : i)
      : [...view.imports, item],
    guilds: view.guilds.map(guild => guild.id !== item.guildId ? guild : {
      ...guild,
      channels: guild.channels.map(c => c.id === item.discordChannelId ? { ...c, import: item } : c),
    }),
  };
}

/**
 * Connects Discord servers (by installing the bot) and imports their text
 * channels into read-only channels of this server.
 */
export function DiscordImportDialog({ server, realtime, onClose, onOpenChannel }: {
  server: Server;
  realtime: Realtime;
  onClose: () => void;
  onOpenChannel: (channelId: string) => void;
}) {
  const t = useT(discord);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<DiscordServer | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const load = useCallback((signal?: AbortSignal) => {
    setLoading(true);
    return api.serverDiscord(server.id, signal)
      .then(result => { if (!signal?.aborted) { setView(result); setError(""); } })
      .catch(cause => { if (!signal?.aborted) setError(message(cause)); })
      .finally(() => { if (!signal?.aborted) setLoading(false); });
  }, [server.id]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => realtime.onEvent(event => {
    if (event.type === "discord.import" && event.serverId === server.id) setView(current => current && withImport(current, event.import));
    if (event.type === "discord.updated" && event.serverId === server.id) { setWaiting(false); void load(); }
  }), [realtime, server.id, load]);

  // Back from the browser after installing the bot.
  useEffect(() => {
    if (!waiting) return;
    const refresh = () => void load();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [waiting, load]);

  async function act(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError("");
    try { await action(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(null); }
  }

  const connect = () => act("connect", async () => {
    const { url } = await api.installDiscord(server.id);
    await openExternal(url);
    setWaiting(true);
  });

  const listed = new Set(view?.guilds.flatMap(g => g.channels.map(c => c.id)) || []);
  const orphans = view?.imports.filter(i => !listed.has(i.discordChannelId)) || [];

  return <dialog ref={ref} className="action-dialog discord-dialog" aria-labelledby="discord-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="dialog-heading"><h2 id="discord-title">{t("dialogTitle")}</h2><button type="button" className="icon-button" aria-label={tc("close")} onClick={onClose}><X size={20} /></button></div>
    <p className="lede">{t.rich("dialogIntro", { server: <strong>{server.name}</strong> })}</p>

    {view?.messageContent === false && <div className="notice warning" role="note"><AlertTriangle size={18} /><p><strong>{t("noMessageContentTitle")}</strong>{t("noMessageContentText")}</p></div>}
    {waiting && <p className="notice" role="status">{t("finishInstall")}</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {loading && !view && <p className="muted" role="status">{tc("loading")}</p>}

    {view?.guilds.map(guild => <section key={guild.id} className={styles.discordGuild} aria-label={t("guildLabel", { name: guild.name })}>
      <header>
        <Avatar name={guild.name} src={guild.icon} size="sm" square />
        <strong>{guild.name}</strong>
        {confirm === guild.id
          ? <span className="button-row"><button className="button danger small" disabled={!!busy} onClick={() => void act(`unlink:${guild.id}`, async () => { await api.unlinkGuild(server.id, guild.id); setConfirm(null); await load(); })}>{t("disconnect")}</button><button className="link-button" onClick={() => setConfirm(null)}>{tc("cancel")}</button></span>
          : <button className="link-button subtle" onClick={() => setConfirm(guild.id)}>{t("disconnect")}</button>}
      </header>
      {confirm === guild.id && <p className="field-help">{t("disconnectHelp")}</p>}
      {guild.error && <p className="inline-error">{guild.error}</p>}
      {guild.available && !guild.channels.length && <p className="muted">{t("noTextChannels")}</p>}
      <ul className={styles.discordChannels}>
        {guild.channels.map(channel => {
          const item = channel.import;
          const state = item && importStatus(item);
          return <li key={channel.id}>
            <div className={styles.discordChannelName}><Hash size={16} aria-hidden="true" /><span>{channel.name}</span>{channel.category && <small>{channel.category}</small>}
              {!item && channel.readable && channel.target && <small>{t("goesTo", { channel: channel.target })}</small>}</div>
            {item && state ? <>
              <small className={`${styles.importStatus} ${state.tone}`} role={state.tone === "error" ? "alert" : undefined}>{state.text}</small>
              <div className="button-row">
                {item.status === "error" && item.phase === "history" && <>
                  <button className="link-button" disabled={!!busy} onClick={() => void act(`retry:${item.channelId}`, async () => { await api.retryDiscord(item.channelId); })}>
                    <RefreshCw size={14} />{t("retry")}
                  </button>
                  <button className="link-button subtle" disabled={!!busy} title={t("finishHint")}
                    onClick={() => void act(`finish:${item.channelId}`, async () => { await api.finishDiscord(item.channelId); })}>
                    {t("finishWithImported")}
                  </button>
                </>}
                <button className="link-button" onClick={() => onOpenChannel(item.channelId)}>{t("open")}</button>
              </div>
            </> : channel.readable
              ? <button className="button secondary small" disabled={!!busy} onClick={() => void act(`import:${channel.id}`, async () => {
                const created = await api.importDiscord(server.id, guild.id, channel.id);
                setView(current => current && withImport(current, created));
              })}><Import size={14} />{busy === `import:${channel.id}` ? t("importing") : t("import")}</button>
              : <small className={`${styles.importStatus} error`} title={t("missingPermissionHint")}>{t("noReadPermission")}</small>}
          </li>;
        })}
      </ul>
    </section>)}

    {orphans.length > 0 && <section className={styles.discordGuild} aria-label={t("otherImports")}>
      <header><strong>{t("otherImports")}</strong></header>
      <ul className={styles.discordChannels}>{orphans.map(item => {
        const state = importStatus(item);
        return <li key={item.channelId}>
          <div className={styles.discordChannelName}><Hash size={16} aria-hidden="true" /><span>{item.discordChannelName}</span></div>
          <small className={`${styles.importStatus} ${state.tone}`}>{state.text}</small>
          <button className="link-button" onClick={() => onOpenChannel(item.channelId)}>{t("open")}</button>
        </li>;
      })}</ul>
    </section>}

    {view && !view.guilds.length && <p className="dialog-empty">{t("noConnectedGuilds")}</p>}
    {(view || !error) && <button className="button primary full" disabled={busy === "connect"} onClick={() => void connect()}><ExternalLink size={16} />{view?.guilds.length ? t("connectAnother") : t("connect")}</button>}
  </dialog>;
}
