import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CircleUserRound, LoaderCircle, MessageSquareText, Search, SquareSlash, Volume2, X } from "lucide-react";
import type { Channel, ChannelHit, MessageHit, SearchResults, Server, User } from "@noxxie/shared";
import { api, message } from "@/lib/api";
import { messageTime } from "@/lib/display";
import { mentionText } from "@/lib/mentions";
import { Avatar } from "@/shared/ui";
import { glidePill } from "@/shared/GlideMenu";
import { lower, useT } from "@/i18n";
import { common } from "@/locales/common";
import { workspace } from "@/locales/workspace";
import { commandName, findCommand, matchCommands, type Command, type CommandContext, type CommandTarget } from "./commands";
import { parseQuery, rankByName } from "./spotlight";
import styles from "./SearchDialog.module.css";

export type SearchPick =
  | { kind: "channel"; channel: ChannelHit }
  /** Opens the conversation with the person. */
  | { kind: "person"; user: User }
  /** Shows the person's profile card. */
  | { kind: "profile"; user: User }
  | { kind: "server"; server: Server }
  | { kind: "message"; message: MessageHit };

type Option =
  | { kind: "person"; user: User }
  | { kind: "server"; server: Server }
  | { kind: "channel"; channel: ChannelHit }
  | { kind: "message"; message: MessageHit }
  | { kind: "command"; command: Command; target: CommandTarget | null; disabled: string | null };

/** Typing pauses this long before searching: fewer requests, and the API allows 30 a minute. */
const DEBOUNCE_MS = 300;
const SERVER_LIMIT = 6;
/** Servers whose channels a `servidor#canal` shortcut looks into. */
const SHORTCUT_SERVERS = 5;
const SHORTCUT_CHANNELS = 20;

const searchedWords = (query: string) => lower(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  .map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

/** Marks the searched words inside a result. */
export function highlight(text: string, query: string): ReactNode {
  const words = searchedWords(query);
  if (!words.length) return text;
  const pattern = new RegExp(`(${words.join("|")})`, "giu");
  return text.split(pattern).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part);
}

/** Moves an index off the second half of a surrogate pair, so an emoji is not cut. */
const whole = (text: string, index: number) => /[\uDC00-\uDFFF]/.test(text[index] ?? "") ? index - 1 : index;

/**
 * The part of a long message around the first searched word, about what the
 * result's two lines show. Messages go up to 4,000 characters: laid out and
 * highlighted whole, twenty of them stall the typing, and the word found could
 * sit past the lines shown.
 */
export function snippet(text: string, query: string, length = 240, before = 60) {
  if (text.length <= length) return text;
  const words = searchedWords(query);
  const at = words.length ? text.search(new RegExp(words.join("|"), "iu")) : -1;
  let start = at > before ? at - before : 0;
  // From the start of a word, unless that skips past the match.
  if (start > 0) {
    const space = text.indexOf(" ", start);
    start = space >= 0 && space < at ? space + 1 : whole(text, start);
  }
  const end = whole(text, Math.min(text.length, start + length));
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

const optionKey = (option: Option) =>
  option.kind === "command" ? `command:${option.command.name}:${option.target?.id ?? ""}:${option.disabled ?? ""}`
  : option.kind === "person" ? `person:${option.user.id}`
  : option.kind === "server" ? `server:${option.server.id}`
  : option.kind === "channel" ? `channel:${option.channel.id}`
  : `message:${option.message.id}`;

const toHit = (channel: Channel, server: Server): ChannelHit =>
  ({ id: channel.id, serverId: server.id, serverName: server.name, name: channel.name, type: channel.type });

/**
 * Global search (Ctrl+K), a "spotlight" to move around the app: people (DMs first),
 * servers, channels and messages; `servidor#canal` goes straight to a channel and
 * `/` runs a command.
 */
export function SearchDialog({ onClose, onPick, servers = [], serverId = null, channels = [], contacts = [], loadChannels, commands }: {
  onClose: () => void;
  onPick: (pick: SearchPick) => void;
  /** The user's servers. */
  servers?: Server[];
  /** The open server, where `#canal` looks. */
  serverId?: string | null;
  /** Channels of the open server, already loaded. */
  channels?: Channel[];
  /** People the user has a conversation with. */
  contacts?: User[];
  /** Channels of another server, for `servidor#canal`. */
  loadChannels?: (serverId: string, signal: AbortSignal) => Promise<Channel[]>;
  commands?: CommandContext;
}) {
  const t = useT(workspace);
  const tc = useT(common);
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResults | null>(null);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [running, setRunning] = useState(false);
  const [active, setActive] = useState(0);
  // Channels of other servers, loaded once per server while the spotlight is open.
  const [remote, setRemote] = useState<Record<string, Channel[]>>({});
  const loaded = useRef(new Set<string>());
  const searched = useRef("");
  const parsed = useMemo(() => parseQuery(query), [query]);

  // Opened before the highlight (a layout effect further down) measures the first result.
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => { setError(""); setNotice(""); }, [query]);

  // Messages and people from the API, only for a plain search (not commands or shortcuts).
  const searchText = parsed.mode === "search" ? parsed.text : "";
  useEffect(() => {
    if (!searchText) { setResults(null); setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      void api.search(searchText, undefined, controller.signal).then(page => {
        searched.current = searchText;
        setResults(page);
      }).catch(cause => { if (!controller.signal.aborted) setError(message(cause)); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [searchText]);

  // Servers a `servidor#canal` shortcut looks into: the open one for `#canal`.
  const shortcutServers = useMemo(() => {
    if (parsed.mode !== "channel") return [];
    if (parsed.server === null) return servers.filter(s => s.id === serverId);
    return rankByName(servers, parsed.server, s => s.name, SHORTCUT_SERVERS);
  }, [parsed, servers, serverId]);

  useEffect(() => {
    const missing = shortcutServers.filter(s => s.id !== serverId && !loaded.current.has(s.id));
    if (!missing.length || !loadChannels) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      for (const server of missing) {
        loaded.current.add(server.id);
        void loadChannels(server.id, controller.signal)
          .then(list => setRemote(current => ({ ...current, [server.id]: list })))
          .catch(cause => {
            loaded.current.delete(server.id);
            if (!controller.signal.aborted) setError(message(cause));
          });
      }
    }, DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [shortcutServers, serverId, loadChannels]);

  const options = useMemo<Option[]>(() => {
    if (parsed.mode === "command") {
      if (!commands) return [];
      if (!parsed.hasArg) {
        return matchCommands(parsed.name).map(command => ({ kind: "command", command, target: null, disabled: command.unavailable(commands, null) }));
      }
      const command = findCommand(parsed.name);
      if (!command) return [];
      const list: Option[] = [];
      if (!command.argRequired && !parsed.arg) list.push({ kind: "command", command, target: null, disabled: command.unavailable(commands, null) });
      for (const target of command.targets?.(commands, parsed.arg) ?? []) {
        list.push({ kind: "command", command, target, disabled: command.unavailable(commands, target) });
      }
      if (!command.targets) list.push({ kind: "command", command, target: null, disabled: command.unavailable(commands, null) });
      return list;
    }
    if (parsed.mode === "channel") {
      return shortcutServers.flatMap(server => {
        const list = server.id === serverId ? channels : remote[server.id] ?? [];
        return rankByName(list.filter(c => c.type === "text" || c.type === "voice"), parsed.channel, c => c.name)
          .map(channel => ({ kind: "channel" as const, channel: toHit(channel, server) }));
      }).slice(0, SHORTCUT_CHANNELS);
    }
    if (parsed.mode !== "search") return [];
    const known = rankByName(contacts, parsed.text, p => p.name);
    const people = [...known, ...(results?.people ?? []).filter(p => !known.some(k => k.id === p.id))];
    return [
      ...people.map(user => ({ kind: "person" as const, user })),
      ...rankByName(servers, parsed.text, s => s.name, SERVER_LIMIT).map(server => ({ kind: "server" as const, server })),
      ...(results?.channels ?? []).map(channel => ({ kind: "channel" as const, channel })),
      ...(results?.messages ?? []).map(item => ({ kind: "message" as const, message: item })),
    ];
  }, [parsed, commands, shortcutServers, serverId, channels, remote, contacts, results, servers, t]);

  // The first result is the one Enter picks whenever the list changes (not on every re-render).
  const optionsKey = options.map(optionKey).join("|");
  useEffect(() => setActive(0), [optionsKey]);

  async function loadMore() {
    if (!results?.nextCursor || more) return;
    setMore(true);
    try {
      const page = await api.search(searched.current, results.nextCursor);
      setResults(current => current && { ...current, messages: [...current.messages, ...page.messages], nextCursor: page.nextCursor });
    } catch (cause) { setError(message(cause)); }
    finally { setMore(false); }
  }

  async function runCommand(option: Extract<Option, { kind: "command" }>) {
    if (!commands || running) return;
    if (option.disabled) { setError(option.disabled); return; }
    if (option.command.argRequired && !option.target) { setQuery(`/${commandName(option.command)} `); return; }
    setRunning(true);
    setError("");
    setNotice("");
    try {
      const result = await option.command.run(commands, option.target);
      if (!result) onClose();
      else if ("query" in result) setQuery(result.query);
      else setNotice(result.notice);
    } catch (cause) { setError(message(cause)); }
    finally { setRunning(false); }
  }

  const choose = (option: Option, secondary = false) => {
    if (option.kind === "command") { void runCommand(option); return; }
    if (option.kind === "person") onPick({ kind: secondary ? "profile" : "person", user: option.user });
    else if (option.kind === "server") onPick({ kind: "server", server: option.server });
    else if (option.kind === "channel") onPick({ kind: "channel", channel: option.channel });
    else onPick({ kind: "message", message: option.message });
    onClose();
  };

  /** Tab completes the command name, then its argument. */
  function complete() {
    if (parsed.mode !== "command") return false;
    const option = options[active];
    if (option?.kind !== "command") return false;
    const name = `/${commandName(option.command)}`;
    const next = !parsed.hasArg
      ? option.command.targets || option.command.usage ? `${name} ` : name
      : option.target ? `${name} ${option.target.label}` : null;
    if (!next || next === query) return false;
    setQuery(next);
    return true;
  }

  const optionId = (index: number) => `search-result-${index}`;

  // The highlight glides from result to result (keys or pointer); when only
  // the layout moves (results arriving, a notice above), it just follows.
  const resultsRef = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const glided = useRef(active);
  useLayoutEffect(() => {
    if (!pill.current) return;
    const item = options.length ? resultsRef.current?.querySelector<HTMLElement>(`#${optionId(active)}`) ?? null : null;
    glidePill(pill.current, item, glided.current === active);
    glided.current = active;
  });
  const option = (index: number, content: ReactNode, label: string, extra?: ReactNode, disabled?: boolean) =>
    <div key={optionId(index)} id={optionId(index)} role="option" aria-selected={index === active} aria-disabled={disabled || undefined} aria-label={label}
      onMouseMove={() => setActive(index)} onClick={() => choose(options[index])}>{content}{extra}</div>;
  const q = parsed.mode === "search" ? searched.current : parsed.mode === "channel" ? parsed.channel : "";
  const section = (kind: Option["kind"], title: string, render: (item: Option, index: number) => ReactNode) => {
    const items = options.map((item, index) => ({ item, index })).filter(entry => entry.item.kind === kind);
    return items.length > 0 && <div role="group" aria-label={title}><h3 className="eyebrow">{title}</h3>
      {items.map(entry => render(entry.item, entry.index))}</div>;
  };

  let empty: ReactNode = null;
  if (parsed.mode === "empty") {
    empty = <div className={styles.searchStatus}>
      <p>{t("searchEmpty")}</p>
      <p className={styles.searchTip}>{t.rich("searchTip", { shortcut: <code>{t("searchShortcut")}</code>, slash: <code>/</code> })}</p>
    </div>;
  } else if (parsed.mode === "command" && !options.length) {
    const command = parsed.hasArg ? findCommand(parsed.name) : undefined;
    empty = <p className={styles.searchStatus} role="status">{command
      ? t("nothingFound", { query: parsed.arg })
      : t.rich("unknownCommand", { command: <code>/{parsed.name}</code>, slash: <code>/</code> })}</p>;
  } else if (parsed.mode === "channel" && !options.length) {
    empty = <p className={styles.searchStatus} role="status">{parsed.server === null && !serverId ? t("openServerFirst")
      : !shortcutServers.length ? t("noServerFound", { query: parsed.server ?? "" })
      : shortcutServers.some(s => s.id !== serverId && !(s.id in remote)) ? <><LoaderCircle size={18} className="spin" /> {t("searchingChannels")}</>
      : t("noChannelFound", { query: parsed.channel })}</p>;
  } else if (parsed.mode === "search" && !options.length) {
    empty = loading || !results ? <p className={styles.searchStatus} role="status"><LoaderCircle size={18} className="spin" /> {t("searching")}</p>
      : <p className={styles.searchStatus} role="status">{t("nothingFound", { query: searched.current })}</p>;
  }

  return <dialog ref={ref} className={styles.searchDialog} aria-label={t("search")} onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}
    onClick={event => { if (event.target === ref.current) onClose(); }}>
    <div className="search-field">
      <Search size={18} />
      <input className="search-input" autoFocus role="combobox" aria-label={t("searchPlaceholder")} placeholder={t("searchPlaceholder")}
        aria-expanded={options.length > 0} aria-controls="search-results" aria-activedescendant={options.length ? optionId(active) : undefined}
        value={query} maxLength={100} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!options.length) return;
            const next = (active + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
            setActive(next);
            document.getElementById(optionId(next))?.scrollIntoView?.({ block: "nearest" });
          } else if (event.key === "Enter" && options[active]) {
            event.preventDefault();
            choose(options[active], event.shiftKey);
          } else if (event.key === "Tab" && !event.shiftKey && complete()) {
            event.preventDefault();
          }
        }} />
      <kbd>Esc</kbd>
      {/* On a phone there is no Esc: the screen-wide search closes here. */}
      <button type="button" className={`icon-button ${styles.searchClose}`} aria-label={tc("close")} title={tc("close")} onClick={onClose}><X size={18} /></button>
    </div>
    <div ref={resultsRef} id="search-results" className={styles.searchResults} role="listbox" aria-label={t("results")} aria-busy={loading || running}>
      <span ref={pill} className="glide-menu__pill" aria-hidden="true" />
      {error && <p className={`inline-error ${styles.searchStatus}`} role="alert">{error}</p>}
      {notice && <p className={styles.searchStatus} role="status">{notice}</p>}
      {empty}

      {section("command", t("commands"), (item, index) => {
        if (item.kind !== "command") return null;
        const { command, target, disabled } = item;
        const name = commandName(command);
        const usage = command.usage;
        const title = target ? `/${name} ${target.label}` : `/${name}${usage ? ` ${usage}` : ""}`;
        return option(index, <>
          <span className={styles.searchIcon}>{target?.user ? <Avatar name={target.user.name} src={target.user.avatar} still={target.user.avatarStill} size="sm" />
            : target?.server ? <Avatar name={target.server.name} src={target.server.icon} size="sm" square /> : <SquareSlash size={16} />}</span>
          <div><strong>{title}</strong><small>{disabled ?? target?.detail ?? command.description}</small></div>
        </>, disabled ? `${title}: ${disabled}` : `${title}: ${target?.detail ?? command.description}`, undefined, !!disabled);
      })}

      {section("person", t("people"), (item, index) => item.kind === "person" && option(index, <>
        <Avatar name={item.user.name} src={item.user.avatar} still={item.user.avatarStill} size="sm" />
        <div><strong>{highlight(item.user.name, q)}</strong>{item.user.pronouns && <small>{item.user.pronouns}</small>}</div>
      </>, t("chatWith", { name: item.user.name }),
      <button type="button" className="icon-button small" tabIndex={-1} aria-label={t("viewProfile", { name: item.user.name })} title={t("viewProfileTitle")}
        onClick={event => { event.stopPropagation(); choose(item, true); }}><CircleUserRound size={16} /></button>))}

      {section("server", t("servers"), (item, index) => item.kind === "server" && option(index, <>
        <Avatar name={item.server.name} src={item.server.icon} size="sm" square />
        <div><strong>{highlight(item.server.name, q)}</strong>{item.server.description && <small>{item.server.description}</small>}</div>
      </>, t("serverOption", { name: item.server.name })))}

      {section("channel", t("channelsAndRooms"), (item, index) => item.kind === "channel" && option(index, <>
        <span className={styles.searchIcon}>{item.channel.type === "voice" ? <Volume2 size={16} /> : <MessageSquareText size={16} />}</span>
        <div><strong>{highlight(item.channel.name, q)}</strong><small>{item.channel.type === "voice" ? t("voiceRoom") : t("textChannel")} · {item.channel.serverName}</small></div>
      </>, t(item.channel.type === "voice" ? "roomOption" : "channelOption", { name: item.channel.name, server: item.channel.serverName })))}

      {section("message", t("messages"), (item, index) => {
        if (item.kind !== "message") return null;
        const text = snippet(mentionText(item.message.content, item.message.mentions), q);
        return option(index, <>
        <Avatar name={item.message.author.name} src={item.message.author.avatar} still={item.message.author.avatarStill} size="sm" />
        <div>
          <small>{t.rich("messageMeta", { author: <strong>{item.message.author.name}</strong>, channel: item.message.channelName, server: item.message.serverName, time: messageTime(item.message.createdAt) })}</small>
          <span className={styles.resultSnippet}>{highlight(text, q)}</span>
        </div>
      </>, t("messageOption", { author: item.message.author.name, channel: item.message.channelName, content: text }));
      })}
      {parsed.mode === "search" && results?.nextCursor && <button className={`button secondary small ${styles.searchMore}`} disabled={more} onClick={() => void loadMore()}>{more ? tc("loading") : t("moreMessages")}</button>}
    </div>
  </dialog>;
}
