import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Download, Headphones, LogIn, Plus, Search, X } from "lucide-react";
import type { Server } from "@noxxie/shared";
import { api } from "@/lib/api";
import { normalize } from "@/features/servers/Members";
import { useT } from "@/i18n";
import { common } from "@/locales/common";
import { servers as serversText } from "@/locales/servers";
import { Avatar, Badge, unreadLabel } from "@/shared/ui";
import styles from "./ServersDialog.module.css";

/** Avatar colors, in turn down the list ("EN" purple, "CL" green, "DB" yellow, "JS" red…). */
const TONES = ["brand", "green", "yellow", "red"] as const;

/** "1 servidor", "8 servidores". */
export function serverCount(count: number) {
  // Zero takes the plural ("0 servidores"), so the form is picked by hand.
  return serversText.t(count === 1 ? "serverCountOne" : "serverCountMany", { count });
}

/** "1 membro", "1.204 membros". */
export function memberCount(count: number) {
  return serversText.t(count === 1 ? "memberCountOne" : "memberCountMany", { count });
}

/**
 * Every server the user is in, as a grid: open one, see who is around, and
 * create, join or import another. The drawer on the left searches by name.
 */
export function ServersDialog({ servers, currentId, callServerId, unread = {}, onClose, onOpen, onCreate, onJoin, onImport }: {
  servers: Server[];
  /** The server on screen, marked "Você está aqui". */
  currentId?: string;
  /** The server of the user's call, whose icon carries the headphones badge. */
  callServerId?: string;
  /** Unread messages per server id. */
  unread?: Record<string, number>;
  onClose: () => void;
  onOpen: (server: Server) => void;
  onCreate: () => void;
  onJoin: () => void;
  onImport: () => void;
}) {
  const t = useT(serversText);
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [drawer, setDrawer] = useState(true);
  const [query, setQuery] = useState("");
  // Fresh member and online counts; the list in the app may be older.
  const [counts, setCounts] = useState<Record<string, Pick<Server, "memberCount" | "onlineCount">>>({});
  // Importing needs the Discord integration, which the API may have turned off.
  const [discord, setDiscord] = useState(true);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal?.();
    // Opening the dialog focuses its first button; the search goes first.
    input.current?.focus();
    return () => dialog?.close?.();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api.servers(controller.signal)
      .then(list => setCounts(Object.fromEntries(list.map(s => [s.id, { memberCount: s.memberCount, onlineCount: s.onlineCount }]))))
      // The counts are a nicety: the grid works without them.
      .catch(() => {});
    api.discord(controller.signal).then(status => setDiscord(status.enabled !== false)).catch(() => {});
    return () => controller.abort();
  }, []);

  const tones = useMemo(() => Object.fromEntries(servers.map((s, index) => [s.id, TONES[index % TONES.length]])), [servers]);
  const q = normalize(query);
  const shown = q ? servers.filter(s => normalize(s.name).includes(q)) : servers;

  function openDrawer() {
    setDrawer(true);
    // The field mounts with the drawer; focus it right after.
    requestAnimationFrame(() => input.current?.focus());
  }

  function closeDrawer() {
    setQuery("");
    setDrawer(false);
    toggle.current?.focus();
  }

  function clearSearch() {
    setQuery("");
    input.current?.focus();
  }

  /** Esc clears the search; with the field empty, it closes the drawer. */
  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Escape") return;
    // Keep the dialog open: this Esc belongs to the field.
    event.preventDefault();
    event.stopPropagation();
    if (query) setQuery("");
    else closeDrawer();
  }

  const pick = (action: () => void) => () => { onClose(); action(); };
  const subtitle = !q ? serverCount(servers.length)
    : shown.length ? t("filteredCount", { shown: shown.length, total: serverCount(servers.length) }) : t("noResults");

  return <dialog ref={ref} className={styles.serversDialog} aria-labelledby="servers-title" aria-describedby="servers-count"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className={`${styles.serversShell} ${drawer ? styles.withDrawer : ""}`}>
      {drawer && <aside className={styles.serversDrawer} aria-label={t("searchServers")}>
        <div className={styles.serversDrawerHeading}>
          <h3 className="eyebrow">{t("searchServers")}</h3>
          <button type="button" className="icon-button small" aria-label={t("closeSearch")} onClick={closeDrawer}><X size={16} /></button>
        </div>
        <div className={`search-field ${styles.serversSearch}`}>
          <Search size={16} />
          <label className="sr-only" htmlFor="servers-search">{t("searchServersByName")}</label>
          <input ref={input} id="servers-search" className="search-input" autoFocus placeholder={t("search")} autoComplete="off" aria-describedby="servers-search-hint"
            value={query} onChange={event => setQuery(event.target.value)} onKeyDown={onSearchKey} />
          {query && <button type="button" className={`icon-button small ${styles.searchClear}`} aria-label={t("clearSearch")} onClick={clearSearch}><X size={14} /></button>}
        </div>
        <p id="servers-search-hint" className={styles.serversHint}>{t("searchHint")}</p>
        <h3 className={`eyebrow ${styles.serversDrawerSection}`}>{t("add")}</h3>
        <button type="button" className="settings-link" onClick={pick(onCreate)}><Plus size={16} />{t("createServer")}</button>
        <button type="button" className="settings-link" onClick={pick(onJoin)}><LogIn size={16} />{t("joinWithInvite")}</button>
        {discord && <button type="button" className="settings-link" onClick={pick(onImport)}><Download size={16} />{t("importDiscord")}</button>}
      </aside>}

      <section className={styles.serversMain}>
        <header className={styles.serversHeading}>
          <div>
            <h2 id="servers-title">{t("yourServers")}</h2>
            <p id="servers-count" aria-live="polite">{subtitle}</p>
          </div>
          <button ref={toggle} type="button" className={`icon-button servers-toggle ${drawer ? "active" : ""}`} aria-pressed={drawer}
            aria-label={drawer ? t("closeServerSearch") : t("searchServers")} title={t("searchServers")}
            onClick={() => (drawer ? closeDrawer() : openDrawer())}><Search size={18} /></button>
          <button type="button" className={`icon-button ${styles.serversClose}`} aria-label={common.t("close")} onClick={onClose}><X size={18} /></button>
        </header>

        {q && !shown.length ? <div className={styles.serversEmpty}>
          <span className={styles.serversEmptyIcon}><Search size={20} /></span>
          <h3>{t("noServerMatch", { query: query.trim() })}</h3>
          <p>{t("noServerMatchHint")}</p>
          <div className="button-row">
            <button type="button" className="button secondary small" onClick={clearSearch}>{t("clearSearch")}</button>
            <button type="button" className="button primary small" onClick={pick(onJoin)}>{t("joinWithInvite")}</button>
          </div>
        </div> : <ul className={styles.serversGrid} aria-label={t("yourServers")}>
          {shown.map(server => {
            const here = server.id === currentId;
            const calling = server.id === callServerId;
            const members = counts[server.id]?.memberCount ?? server.memberCount;
            const online = counts[server.id]?.onlineCount ?? server.onlineCount;
            const unreadCount = unread[server.id] || 0;
            const details = [here && t("hereDetail"), calling && t("inCallDetail"), unreadCount > 0 && unreadLabel(unreadCount)].filter(Boolean).join(", ");
            return <li key={server.id}>
              <button type="button" className={`${styles.serverCard} ${here ? "current" : ""}`} aria-current={here ? "true" : undefined}
                aria-label={details ? t("openServerDetails", { server: server.name, details }) : t("openServer", { server: server.name })} onClick={pick(() => onOpen(server))}>
                <span className={styles.serverCardTop}>
                  <span className={`${styles.serverCardAvatar} tone-${tones[server.id]}`}>
                    <Avatar name={server.name} src={server.icon} size="sm" />
                    {calling && <span className={styles.serverCardCall} aria-hidden="true"><Headphones size={10} strokeWidth={3} /></span>}
                  </span>
                  {here ? <span className={styles.hereTag}>{t("youAreHere")}</span> : <Badge count={unreadCount} />}
                </span>
                <strong className={styles.serverCardName}>{server.name}</strong>
                {members !== undefined && <small className={styles.serverCardMeta}>
                  <span>{memberCount(members)}</span>
                  {online !== undefined && <><span aria-hidden="true">·</span><span className="status-dot ok" /><span>{t("onlineCount", { online })}</span></>}
                </small>}
              </button>
            </li>;
          })}
          {!q && <li>
            <button type="button" className={`${styles.serverCard} ${styles.addCard}`} onClick={pick(onCreate)}>
              <span className={styles.addCardIcon}><Plus size={18} /></span>
              {t("createOrJoin")}
            </button>
          </li>}
        </ul>}
      </section>
    </div>
  </dialog>;
}
