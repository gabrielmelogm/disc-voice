import { useEffect, useState } from "react";
import { Check, MessageCircle, Search, UserMinus, UserPlus, Users, X } from "lucide-react";
import type { Friendship, User } from "@noxxie/shared";
import type { FriendsState } from "@/hooks/useFriends";
import { useT } from "@/i18n";
import { api, message } from "@/lib/api";
import { isOnline, STATUS_LABELS } from "@/lib/presence";
import { common } from "@/locales/common";
import { dms } from "@/locales/dms";
import { Avatar, Badge } from "@/shared/ui";
import styles from "./Friends.module.css";

type Tab = "online" | "all" | "pending" | "add";

/** Where the user stands with someone, from the friends list. */
export function friendshipWith(friends: Pick<FriendsState, "friends" | "incoming" | "outgoing">, userId: string): Friendship {
  if (friends.friends.some(f => f.user.id === userId)) return "friends";
  if (friends.incoming.some(r => r.user.id === userId)) return "incoming";
  if (friends.outgoing.some(r => r.user.id === userId)) return "outgoing";
  return "none";
}

/** Friends, requests and finding new friends: the page behind "Amigos". */
export function FriendsPage({ friends, selfId, onMessage }: {
  friends: FriendsState;
  selfId: string;
  onMessage: (user: User) => Promise<void>;
}) {
  const t = useT(dms);
  const tc = useT(common);
  const [tab, setTab] = useState<Tab>(friends.incoming.length ? "pending" : "online");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);

  async function run(key: string, change: () => Promise<unknown>) {
    if (busy) return;
    setBusy(key);
    setError("");
    try { await change(); setConfirming(null); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(null); }
  }

  const online = friends.friends.filter(f => isOnline(f.status));
  const shown = tab === "online" ? online : friends.friends;
  const pending = friends.incoming.length + friends.outgoing.length;
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "online", label: t("online") },
    { id: "all", label: t("all") },
    { id: "pending", label: t("pending"), count: friends.incoming.length },
    { id: "add", label: t("addFriend") },
  ];

  return <main className={`channel-main ${styles.friendsPage}`}>
    <header className="channel-header">
      <span className="channel-icon"><Users size={20} /></span>
      <div><h1>{t("friends")}</h1><p>{t("friendCount", { count: friends.friends.length })} · {t("onlineCount", { count: online.length })}</p></div>
      <span />
      <nav className="channel-tabs" aria-label={t("friendSections")}>
        {tabs.map(item => <button key={item.id} className={`tab ${tab === item.id ? "selected" : ""}`} aria-current={tab === item.id ? "page" : undefined}
          aria-label={item.count ? t("tabWithRequests", { label: item.label, count: item.count }) : undefined}
          onClick={() => { setTab(item.id); setError(""); }}>
          {item.label}{!!item.count && <Badge count={item.count} />}
        </button>)}
      </nav>
    </header>

    <div className={styles.friendsBody}>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {friends.error && <p className="inline-error" role="alert">{friends.error} <button className="link-button" onClick={friends.retry}>{tc("retry")}</button></p>}
      {friends.loading && <p className="muted" role="status">{t("loadingFriends")}</p>}

      {(tab === "online" || tab === "all") && !friends.loading && <>
        <h2 className="eyebrow">{tab === "online" ? t("onlineHeading", { count: online.length }) : t("allHeading", { count: friends.friends.length })}</h2>
        {!shown.length && <p className="dialog-empty">{friends.friends.length ? t("noFriendsOnline") : t("noFriends")}</p>}
        <ul className={styles.friendList} aria-label={t("friends")}>
          {shown.map(({ user, status }) => <li key={user.id} className={styles.friendRow}>
            <Avatar name={user.name} src={user.avatar} still={user.avatarStill} status={status} />
            <div><strong>{user.name}</strong><small>{STATUS_LABELS[status]}</small></div>
            {confirming === user.id ? <span className={styles.friendActions}>
              <span className="muted">{t("removeConfirm", { name: user.name })}</span>
              <button className="button danger small" disabled={!!busy} onClick={() => void run(user.id, () => friends.remove(user.id))}>{tc("remove")}</button>
              <button className="button secondary small" disabled={!!busy} onClick={() => setConfirming(null)}>{tc("cancel")}</button>
            </span> : <span className={styles.friendActions}>
              <button className="icon-button" aria-label={t("messageTo", { name: user.name })} title={t("sendMessage")} disabled={!!busy}
                onClick={() => void run(user.id, () => onMessage(user))}><MessageCircle size={18} /></button>
              <button className="icon-button" aria-label={t("removeFromFriends", { name: user.name })} title={t("removeFriend")} disabled={!!busy}
                onClick={() => setConfirming(user.id)}><UserMinus size={18} /></button>
            </span>}
          </li>)}
        </ul>
      </>}

      {tab === "pending" && !friends.loading && <>
        {!pending && <p className="dialog-empty">{t("noPendingRequests")}</p>}
        {!!friends.incoming.length && <h2 className="eyebrow">{t("receivedHeading", { count: friends.incoming.length })}</h2>}
        <ul className={styles.friendList} aria-label={t("receivedRequests")}>
          {friends.incoming.map(({ user }) => <li key={user.id} className={styles.friendRow}>
            <Avatar name={user.name} src={user.avatar} still={user.avatarStill} />
            <div><strong>{user.name}</strong><small>{t("wantsToBeFriends")}</small></div>
            <span className={styles.friendActions}>
              <button className="icon-button" aria-label={t("acceptRequestFrom", { name: user.name })} title={t("accept")} disabled={!!busy}
                onClick={() => void run(user.id, () => friends.accept(user.id))}><Check size={18} /></button>
              <button className="icon-button" aria-label={t("declineRequestFrom", { name: user.name })} title={t("decline")} disabled={!!busy}
                onClick={() => void run(user.id, () => friends.remove(user.id))}><X size={18} /></button>
            </span>
          </li>)}
        </ul>
        {!!friends.outgoing.length && <h2 className="eyebrow">{t("sentHeading", { count: friends.outgoing.length })}</h2>}
        <ul className={styles.friendList} aria-label={t("sentRequests")}>
          {friends.outgoing.map(({ user }) => <li key={user.id} className={styles.friendRow}>
            <Avatar name={user.name} src={user.avatar} still={user.avatarStill} />
            <div><strong>{user.name}</strong><small>{t("requestSent")}</small></div>
            <span className={styles.friendActions}>
              <button className="icon-button" aria-label={t("cancelRequestTo", { name: user.name })} title={t("cancelRequest")} disabled={!!busy}
                onClick={() => void run(user.id, () => friends.remove(user.id))}><X size={18} /></button>
            </span>
          </li>)}
        </ul>
      </>}

      {tab === "add" && <AddFriend friends={friends} selfId={selfId} busy={busy} run={run} />}
    </div>
  </main>;
}

function AddFriend({ friends, selfId, busy, run }: {
  friends: FriendsState;
  selfId: string;
  busy: string | null;
  run: (key: string, change: () => Promise<unknown>) => Promise<void>;
}) {
  const t = useT(dms);
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<User[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");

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

  return <section className={styles.addFriend} aria-labelledby="add-friend-title">
    <h2 id="add-friend-title">{t("addFriend")}</h2>
    <p className="muted">{t("addFriendIntro")}</p>
    <div className="search-field"><Search size={16} /><label className="sr-only" htmlFor="friend-search">{t("searchPeople")}</label>
      <input id="friend-search" className="search-input" placeholder={t("searchByName")} value={query} onChange={event => setQuery(event.target.value)} /></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {searching && <p className="muted" role="status">{t("searching")}</p>}
    {!searching && query.trim() && !people.length && !error && <p className="dialog-empty">{t("nobodyFound")}</p>}
    <ul className={styles.friendList} aria-label={t("peopleFound")}>
      {people.map(person => {
        const relation = friendshipWith(friends, person.id);
        return <li key={person.id} className={styles.friendRow}>
          <Avatar name={person.name} src={person.avatar} still={person.avatarStill} />
          <div><strong>{person.name}</strong>{person.pronouns && <small>{person.pronouns}</small>}</div>
          <span className={styles.friendActions}>
            {relation === "friends" ? <span className="muted">{t("alreadyFriends")}</span>
              : relation === "outgoing" ? <span className="muted">{t("requestSent")}</span>
              : <button className="button primary small" disabled={!!busy} onClick={() => void run(person.id, () => friends.add(person.id))}>
                <UserPlus size={16} />{relation === "incoming" ? t("acceptRequest") : t("add")}
              </button>}
          </span>
        </li>;
      })}
    </ul>
  </section>;
}
