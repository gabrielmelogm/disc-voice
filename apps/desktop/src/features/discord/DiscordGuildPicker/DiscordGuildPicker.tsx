import { useCallback, useEffect, useState } from "react";
import { Check, ExternalLink, Import, LoaderCircle } from "lucide-react";
import type { DiscordGuildOption, Server } from "@noxxie/shared";
import { useT } from "@/i18n";
import { api, message } from "@/lib/api";
import { openExternal } from "@/lib/external";
import type { Realtime } from "@/lib/realtime";
import { discord } from "@/locales/discord";
import { Avatar } from "@/shared/ui";
import styles from "./DiscordGuildPicker.module.css";

/** Where the import of one Discord server stands. */
type Progress =
  | { stage: "importing" }
  /** The server exists; the bot is being added on Discord's page. */
  | { stage: "installing"; server: Server }
  /** `warning` comes from the API; otherwise the channel count, or null when the bot brought them. */
  | { stage: "done"; server: Server; warning?: string; channels: number | null };

/**
 * The Discord servers the user manages. Importing one creates a noxxie
 * server with its name and icon, then its text and voice channels (after
 * adding the bot to it when it isn't there yet).
 */
export function DiscordGuildPicker({ realtime, onServer, onOpen }: {
  realtime?: Realtime;
  /** A server was created (its channels may still be on their way). */
  onServer: (server: Server) => void;
  /** Opens a server imported earlier. */
  onOpen?: (serverId: string) => void;
}) {
  const t = useT(discord);
  const [guilds, setGuilds] = useState<DiscordGuildOption[] | null>(null);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<Record<string, Progress>>({});

  const load = useCallback((signal?: AbortSignal) => api.discordGuilds(signal)
    .then(result => { if (!signal?.aborted) { setGuilds(result); setError(""); } })
    .catch(cause => { if (!signal?.aborted) setError(message(cause)); }), []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // The API announces the server's channels once the bot is in.
  useEffect(() => realtime?.onEvent(event => {
    if (event.type !== "discord.updated" || !event.serverId) return;
    setProgress(current => {
      const entry = Object.entries(current).find(([, p]) => p.stage === "installing" && p.server.id === event.serverId);
      if (!entry) return current;
      const [guild, p] = entry as [string, Extract<Progress, { stage: "installing" }>];
      return { ...current, [guild]: { stage: "done", server: p.server, channels: null } };
    });
    void load();
  }), [realtime, load]);

  async function importGuild(guild: DiscordGuildOption) {
    setProgress(current => ({ ...current, [guild.id]: { stage: "importing" } }));
    setError("");
    try {
      const result = await api.importDiscordGuild(guild.id);
      const server = result.server.server;
      onServer(server);
      if (result.installUrl) {
        setProgress(current => ({ ...current, [guild.id]: { stage: "installing", server } }));
        await openExternal(result.installUrl);
      } else {
        const done: Progress = { stage: "done", server, warning: result.warning || undefined, channels: result.channels };
        setProgress(current => ({ ...current, [guild.id]: done }));
        void load();
      }
    } catch (cause) {
      setProgress(current => { const next = { ...current }; delete next[guild.id]; return next; });
      setError(message(cause));
    }
  }

  if (!guilds) {
    return <>
      {!error && <p className="muted" role="status">{t("loadingGuilds")}</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </>;
  }

  return <div className="stack-form">
    {!guilds.length && <p className="dialog-empty">{t("noGuilds")}</p>}
    {!!guilds.length && <ul className={styles.guildOptions} aria-label={t("yourGuilds")}>
      {guilds.map(guild => {
        const state = progress[guild.id];
        const hint = state?.stage === "installing" ? t("hintInstalling")
          : state?.stage === "done" ? state.warning || (state.channels === null
            ? t("importedWithDiscordChannels")
            : t("importedWithChannels", { channels: t("channelCount", { count: state.channels }) }))
          : guild.importedServerId ? t("hintAlreadyImported")
          : guild.botInstalled ? t("hintBotInstalled")
          : t("hintAddBot");
        return <li key={guild.id}>
          <Avatar name={guild.name} src={guild.icon} size="md" square />
          <span className={styles.guildOptionName}><strong>{guild.name}</strong><small role={state ? "status" : undefined}>{hint}</small></span>
          {state?.stage === "importing" ? <button className="button secondary small" disabled><LoaderCircle size={15} className="spin" />{t("importing")}</button>
            : state?.stage === "installing" ? <button className="button secondary small" disabled><ExternalLink size={15} />{t("inBrowser")}</button>
            : state?.stage === "done" || guild.importedServerId
              ? <button className="button secondary small" disabled={!onOpen} onClick={() => onOpen?.(state?.stage === "done" ? state.server.id : guild.importedServerId!)}><Check size={15} />{onOpen ? t("open") : t("imported")}</button>
              : <button className="button primary small" aria-label={t("importGuild", { name: guild.name })} disabled={Object.values(progress).some(p => p.stage === "importing")} onClick={() => void importGuild(guild)}><Import size={15} />{t("import")}</button>}
        </li>;
      })}
    </ul>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div>;
}
