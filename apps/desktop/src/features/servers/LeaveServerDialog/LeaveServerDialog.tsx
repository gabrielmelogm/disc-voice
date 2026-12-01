import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Volume2, X } from "lucide-react";
import type { Server, ServerMember, User } from "@noxxie/shared";
import { api, message } from "@/lib/api";
import type { Voice, VoiceState } from "@/lib/voice";
import { normalize } from "@/features/servers/Members";
import { TopRoleBadge, useServerRoles } from "@/features/servers/ServerRoles";
import { memberCount } from "@/features/servers/ServersDialog";
import { compareText, useT } from "@/i18n";
import { common } from "@/locales/common";
import { servers } from "@/locales/servers";
import { Avatar } from "@/shared/ui";
import styles from "./LeaveServerDialog.module.css";

/** With more people than this, the new owner list gets a search field. */
const SEARCH_FROM = 7;

/**
 * Confirms leaving a server and says what the user loses. In a call there,
 * the call ends too. The owner hands the server to another member first.
 * Unless asked not to, a notice is posted in the server's first text channel.
 */
export function LeaveServerDialog({ server, self, members, voice, voiceState, onClose, onLeft }: {
  server: Server;
  self: User;
  members: ServerMember[];
  voice: Voice;
  voiceState: VoiceState;
  onClose: () => void;
  onLeft: () => void;
}) {
  const t = useT(servers);
  const ref = useRef<HTMLDialogElement>(null);
  const { badges } = useServerRoles();
  const [silent, setSilent] = useState(false);
  const [newOwner, setNewOwner] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const owner = server.ownerId === self.id;
  const topRole = badges[self.id]?.roles[0]?.name;
  const call = voiceState.channel?.serverId === server.id && voiceState.status !== "error" ? voiceState.channel : null;
  const others = useMemo(() => {
    const rank = (m: ServerMember) => badges[m.user.id]?.roles[0]?.position ?? 0;
    return members.filter(m => m.user.id !== self.id)
      .sort((a, b) => rank(b) - rank(a) || compareText(a.user.name, b.user.name));
  }, [members, self.id, badges, t.locale]);
  const q = normalize(query);
  const candidates = q ? others.filter(m => normalize(m.user.name).includes(q)) : others;
  // Members load with the server; until then the owner can't pick anyone.
  const alone = owner && members.length > 0 && others.length === 0;
  const count = server.memberCount ?? members.length;

  async function confirm() {
    if (owner && !newOwner) return;
    setBusy(true);
    setError("");
    try {
      if (call) voice.hangUp();
      await api.leaveServer(server.id, { newOwnerId: owner ? newOwner ?? undefined : undefined, silent });
      onLeft();
    } catch (cause) {
      setError(message(cause));
      setBusy(false);
    }
  }

  const action = owner ? t("transferAndLeave") : call ? t("leaveAndHangUp") : t("leaveServer");

  return <dialog ref={ref} className={`action-dialog ${styles.dialog}`} aria-labelledby="leave-title" aria-describedby="leave-consequences"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form method="dialog" onSubmit={event => { event.preventDefault(); void confirm(); }}>
      <div className={styles.heading}>
        <Avatar name={server.name} src={server.icon} size="lg" square className={styles.icon} />
        <div className={styles.title}>
          <h2 id="leave-title">{t("leaveTitle", { server: server.name })}</h2>
          {count > 0 && <p>{memberCount(count)}</p>}
        </div>
        <button type="button" className="icon-button" aria-label={common.t("close")} onClick={onClose} disabled={busy}><X size={20} /></button>
      </div>

      <ul id="leave-consequences" className={styles.consequences}>
        {owner ? <>
          <li>{topRole ? t("leaveOwnerWithRole", { role: topRole }) : t("leaveOwner")}</li>
          <li>{t("leaveChannelsStay")}</li>
        </> : <>
          <li>{t("leaveLoseAccess")}</li>
          {topRole && <li>{t("leaveRoleRemoved", { role: topRole })}</li>}
        </>}
        <li>{t("leaveNeedInvite")}</li>
      </ul>

      {call && <p className={styles.callNotice} role="note">
        <span className={styles.callIcon} aria-hidden="true"><Volume2 size={18} /></span>
        <span>{t.rich("leaveCallNotice", { channel: <strong>{call.name}</strong> })}</span>
      </p>}

      {owner && <>
        <p className={styles.ownerNotice}>{alone
          ? t("leaveAlone")
          : t("leaveOwnerNotice")}</p>
        {!alone && <div className={styles.ownerPicker}>
          <h3 className="eyebrow" id="new-owner-label">{t("newOwner")}</h3>
          {others.length >= SEARCH_FROM && <div className="search-field compact"><Search size={14} />
            <label className="sr-only" htmlFor="new-owner-search">{t("searchPeopleByName")}</label>
            <input id="new-owner-search" className="search-input" placeholder={t("searchByName")} value={query} disabled={busy}
              onChange={event => setQuery(event.target.value)} /></div>}
          <div className={styles.candidates} role="radiogroup" aria-labelledby="new-owner-label">
            {candidates.map(m => <label key={m.user.id} className={`${styles.candidate} ${newOwner === m.user.id ? styles.checked : ""}`}>
              <input type="radio" name="new-owner" value={m.user.id} checked={newOwner === m.user.id} disabled={busy}
                onChange={() => setNewOwner(m.user.id)} />
              <Avatar name={m.user.name} src={m.user.avatar} still={m.user.avatarStill} size="sm" status={m.status} />
              <span className={styles.candidateName}>{m.user.name}</span>
              <TopRoleBadge badge={badges[m.user.id]} />
            </label>)}
            {q && !candidates.length && <p className="muted">{t("nobodyFound")}</p>}
            {!members.length && <p className="muted" role="status">{t("loadingPeople")}</p>}
          </div>
        </div>}
      </>}

      <label className={styles.silent}>
        <input type="checkbox" role="switch" className="switch" checked={silent} disabled={busy} onChange={event => setSilent(event.target.checked)} />
        <span>{t("leaveSilently")}</span>
      </label>

      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button secondary" onClick={onClose} disabled={busy}>{common.t("cancel")}</button>
        <button type="submit" className="button danger" disabled={busy || alone || (owner && !newOwner)}>{busy ? t("leaving") : action}</button>
      </div>
    </form>
  </dialog>;
}
