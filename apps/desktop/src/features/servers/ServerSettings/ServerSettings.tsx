import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy, ImagePlus, Import, Plus, Search, Trash2, X } from "lucide-react";
import type { Ban, InviteLifetime, Role, Server, ServerInvite, ServerMember } from "@noxxie/shared";
import { api, message, type RoleChanges } from "@/lib/api";
import { fileProblem, isImage, uploadFile } from "@/lib/files";
import { DEFAULT_INVITE_LIFETIME, expiresIn, INVITE_LIFETIMES, INVITE_MAX_USES, inviteActive, usesLabel } from "@/lib/invites";
import {
  can, canChange, colorHex, hasBit, outranksRole, parseColor, PERMISSION_OPTIONS, ROLE_COLORS, toggleBit, type Access,
} from "@/lib/roles";
import { normalize } from "@/features/servers/Members";
import { RoleChip, useServerRoles } from "@/features/servers/ServerRoles";
import { formatDate, useT } from "@/i18n";
import { common } from "@/locales/common";
import { roles as rolesText } from "@/locales/roles";
import { servers } from "@/locales/servers";
import { Avatar, Switch } from "@/shared/ui";
import styles from "./ServerSettings.module.css";

export type ServerSettingsPage = "overview" | "roles" | "invites" | "bans";

/** Which settings pages the user can open; none means no settings at all. */
export function settingsPages(access: Access): ServerSettingsPage[] {
  return [
    ...(access.owner || can(access, "manageServer") ? ["overview" as const] : []),
    ...(can(access, "manageRoles") ? ["roles" as const] : []),
    ...(can(access, "createInvite") ? ["invites" as const] : []),
    ...(can(access, "banMembers") ? ["bans" as const] : []),
  ];
}

/** Message keys of the page names. */
const PAGE_LABELS = { overview: "pageOverview", roles: "pageRoles", invites: "pageInvites", bans: "pageBans" } as const satisfies Record<ServerSettingsPage, string>;

/** Server settings: name and description, roles and their permissions, invites, bans. */
export function ServerSettings({ server, members, onClose, onDiscord }: {
  server: Server;
  members: ServerMember[];
  onClose: () => void;
  /** Opens the Discord import; only for the server owner. */
  onDiscord?: () => void;
}) {
  const t = useT(servers);
  const ref = useRef<HTMLDialogElement>(null);
  const { self } = useServerRoles();
  const pages = settingsPages(self);
  const [page, setPage] = useState<ServerSettingsPage>(pages[0] ?? "overview");

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  // Losing the permission (e.g. a role changed) closes what it opened.
  useEffect(() => { if (!pages.length) onClose(); }, [pages.length, onClose]);
  const shown = pages.includes(page) ? page : pages[0];

  return <dialog ref={ref} className={`action-dialog ${styles.serverSettings}`} aria-labelledby="server-settings-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="dialog-heading"><h2 id="server-settings-title">{t("settingsTitle", { server: server.name })}</h2>
      <button type="button" className="icon-button" aria-label={common.t("close")} onClick={onClose}><X size={20} /></button></div>
    {pages.length > 1 && <div className={styles.settingsTabs} role="tablist" aria-label={t("sections")}>
      {pages.map(item => <button key={item} type="button" role="tab" aria-selected={item === shown} className={item === shown ? "active" : ""}
        onClick={() => setPage(item)}>{t(PAGE_LABELS[item])}</button>)}
    </div>}
    <div className={styles.settingsContent} role="tabpanel" aria-label={shown ? t(PAGE_LABELS[shown]) : undefined}>
      <div className={styles.settingsBody}>
        {shown === "overview" && <Overview server={server} access={self} onDiscord={onDiscord} />}
        {shown === "roles" && <Roles server={server} members={members} access={self} />}
        {shown === "invites" && <Invites server={server} access={self} />}
        {shown === "bans" && <Bans server={server} />}
      </div>
    </div>
  </dialog>;
}

/** A new icon being sent (`id` once it is up), or null to remove the current one. */
type IconChange = { preview: string; progress: number; id?: string } | null;

function Overview({ server, access, onDiscord }: { server: Server; access: Access; onDiscord?: () => void }) {
  const t = useT(servers);
  const editable = can(access, "manageServer");
  const [name, setName] = useState(server.name);
  const [description, setDescription] = useState(server.description ?? "");
  // undefined: the icon stays as it is.
  const [icon, setIcon] = useState<IconChange | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const uploading = !!icon && !icon.id;
  const changed = name.trim() !== server.name || description.trim() !== (server.description ?? "") || icon !== undefined;
  const shownIcon = icon === undefined ? server.icon : icon?.preview ?? null;

  useEffect(() => () => upload.current?.abort(), []);
  // Frees the preview once it is replaced, removed or saved.
  const preview = icon?.preview;
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  function pickIcon(file: File | undefined) {
    if (!file) return;
    const problem = fileProblem(file) ?? (isImage(file.type) ? null : t("iconMustBeImage"));
    setSaved(false);
    if (problem) { setError(problem); return; }
    setError("");
    upload.current?.abort();
    const controller = new AbortController();
    upload.current = controller;
    const url = URL.createObjectURL(file);
    const update = (changes: Partial<NonNullable<IconChange>>) => setIcon(current => current?.preview === url ? { ...current, ...changes } : current);
    setIcon({ preview: url, progress: 0 });
    uploadFile(file, progress => update({ progress }), controller.signal)
      .then(uploaded => update({ id: uploaded.id, progress: 1 }))
      .catch(cause => {
        if (controller.signal.aborted) return;
        setIcon(current => current?.preview === url ? undefined : current);
        setError(message(cause));
      });
  }

  function removeIcon() {
    upload.current?.abort();
    setIcon(server.icon ? null : undefined);
    setSaved(false);
  }

  async function save() {
    setBusy(true);
    setError("");
    setSaved(false);
    const changes: { name: string; description: string; icon?: string | null } = { name: name.trim(), description: description.trim() };
    if (icon !== undefined) changes.icon = icon?.id ?? null;
    // Everyone (the user included) gets the new name and icon over the realtime connection.
    try { await api.updateServer(server.id, changes); setIcon(undefined); setSaved(true); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }

  async function remove() {
    setDeleting(true);
    setError("");
    // The realtime event takes the server away from every member, the user included.
    try { await api.deleteServer(server.id); }
    catch (cause) { setError(message(cause)); setDeleting(false); }
  }

  return <div className={styles.settingsSection}>
    {editable && <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="field"><span className="field-label" id="server-icon-label">{t("serverIcon")}</span>
        <div className={styles.serverIconField} role="group" aria-labelledby="server-icon-label">
          <Avatar name={name.trim() || server.name} src={shownIcon} size="xl" square />
          <div className={styles.serverIconActions}>
            <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp" aria-label={t("iconFile")}
              onChange={event => { pickIcon(event.target.files?.[0]); event.target.value = ""; }} />
            <button type="button" className="button secondary small" disabled={busy} onClick={() => picker.current?.click()}><ImagePlus size={16} />{t("changeIcon")}</button>
            {shownIcon && <button type="button" className="button danger-soft small" disabled={busy} onClick={removeIcon}><Trash2 size={16} />{t("removeIcon")}</button>}
            <small className="field-help" role="status">{uploading ? t("uploadingPercent", { percent: Math.round((icon?.progress ?? 0) * 100) }) : t("iconHelp")}</small>
          </div>
        </div>
      </div>
      <div className="field"><label htmlFor="server-name">{t("serverName")}</label>
        <input id="server-name" required maxLength={100} value={name} disabled={busy} onChange={event => { setName(event.target.value); setSaved(false); }} /></div>
      <div className="field"><label htmlFor="server-description">{t("description")}</label>
        <textarea id="server-description" maxLength={300} rows={3} value={description} disabled={busy} placeholder={t("descriptionPlaceholder")}
          onChange={event => { setDescription(event.target.value); setSaved(false); }} /></div>
      <div className="dialog-actions">
        {saved && <span className="muted" role="status">{t("changesSaved")}</span>}
        <button type="submit" className="button primary" disabled={busy || uploading || !changed || !name.trim()}>{busy ? common.t("saving") : t("saveChanges")}</button>
      </div>
    </form>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {access.owner && onDiscord && <section className={styles.serverImport} aria-labelledby="import-title">
      <h3 id="import-title">{t("importDiscord")}</h3>
      <p className="muted">{t("importDescription")}</p>
      <button type="button" className="button secondary" onClick={onDiscord}><Import size={16} />{t("importDiscord")}</button>
    </section>}
    {access.owner && <section className={styles.serverDanger} aria-labelledby="danger-title">
      <h3 id="danger-title">{t("deleteServer")}</h3>
      <p className="muted">{t("deleteServerDescription")}</p>
      {confirming ? <form onSubmit={event => { event.preventDefault(); void remove(); }}>
        <div className="field"><label htmlFor="delete-confirm">{t.rich("typeToConfirm", { name: <strong>{server.name}</strong> })}</label>
          <input id="delete-confirm" autoFocus value={typed} disabled={deleting} onChange={event => setTyped(event.target.value)} /></div>
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={() => { setConfirming(false); setTyped(""); }}>{common.t("cancel")}</button>
          <button type="submit" className="button danger" disabled={deleting || typed.trim() !== server.name}><Trash2 size={16} />{deleting ? t("deleting") : t("deleteServer")}</button>
        </div>
      </form> : <button type="button" className="button danger" onClick={() => setConfirming(true)}><Trash2 size={16} />{t("deleteServer")}</button>}
    </section>}
  </div>;
}

type RoleTab = "display" | "permissions" | "members";

function Roles({ server, members, access }: { server: Server; members: ServerMember[]; access: Access }) {
  const t = useT(rolesText);
  const { roles } = useServerRoles();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const custom = roles.filter(role => !role.everyone);
  const selected = roles.find(role => role.id === selectedId) ?? roles[0];

  async function create() {
    setBusy(true);
    setError("");
    try { const role = await api.createRole(server.id, { name: t("newRoleName") }); setSelectedId(role.id); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }

  async function move(role: Role, by: -1 | 1) {
    const ids = custom.map(r => r.id);
    const from = ids.indexOf(role.id);
    const to = from + by;
    if (to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    setError("");
    try { await api.reorderRoles(server.id, ids); }
    catch (cause) { setError(message(cause)); }
  }

  const movable = (role: Role, by: -1 | 1) => {
    const other = custom[custom.indexOf(role) + by];
    return !!other && outranksRole(access, role.position) && outranksRole(access, other.position);
  };

  return <div className={styles.rolesSettings}>
    <div className={styles.rolesList}>
      <button type="button" className="button primary small full" disabled={busy} onClick={() => void create()}><Plus size={16} />{t("createRole")}</button>
      <p className="field-help">{t("rolesHint")}</p>
      <ul aria-label={t("serverRoles")}>
        {roles.map(role => <li key={role.id} className={role.id === selected?.id ? "selected" : ""}>
          <button type="button" className={styles.rolePick} aria-pressed={role.id === selected?.id} onClick={() => setSelectedId(role.id)}>
            <RoleChip role={role} /><small>{role.everyone ? t("everyoneCount") : `${members.filter(m => m.roles.includes(role.id)).length}`}</small>
          </button>
          {!role.everyone && <span className={styles.roleOrder}>
            <button type="button" className="icon-button small" aria-label={t("moveUp", { role: role.name })} disabled={!movable(role, -1)} onClick={() => void move(role, -1)}><ArrowUp size={14} /></button>
            <button type="button" className="icon-button small" aria-label={t("moveDown", { role: role.name })} disabled={!movable(role, 1)} onClick={() => void move(role, 1)}><ArrowDown size={14} /></button>
          </span>}
        </li>)}
      </ul>
      {error && <p className="inline-error" role="alert">{error}</p>}
    </div>
    {selected && <RoleEditor key={selected.id} server={server} role={selected} members={members} access={access} onDeleted={() => setSelectedId(null)} />}
  </div>;
}

function RoleEditor({ server, role, members, access, onDeleted }: {
  server: Server; role: Role; members: ServerMember[]; access: Access; onDeleted: () => void;
}) {
  const t = useT(rolesText);
  const editable = role.everyone || outranksRole(access, role.position);
  const [tab, setTab] = useState<RoleTab>(role.everyone ? "permissions" : "display");
  const [name, setName] = useState(role.name);
  const [color, setColor] = useState<number | null>(role.color);
  const [permissions, setPermissions] = useState(role.permissions);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState("");
  const holders = members.filter(m => m.roles.includes(role.id));
  const changed = name.trim() !== role.name || color !== role.color || permissions !== role.permissions;

  const options = useMemo(() => {
    const q = normalize(query);
    return PERMISSION_OPTIONS.filter(option => !q || normalize(`${option.label} ${option.description}`).includes(q));
  }, [query, t]);

  async function save() {
    const changes: RoleChanges = {};
    if (!role.everyone && name.trim() !== role.name) changes.name = name.trim();
    if (color !== role.color) changes.color = color;
    if (permissions !== role.permissions) changes.permissions = permissions;
    setBusy(true);
    setError("");
    try { await api.updateRole(server.id, role.id, changes); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }

  async function remove() {
    setBusy(true);
    setError("");
    try { await api.deleteRole(server.id, role.id); onDeleted(); }
    catch (cause) { setError(message(cause)); setBusy(false); }
  }

  async function assign(userId: string, give: boolean) {
    setError("");
    try { await api.assignRole(server.id, userId, role.id, give); if (give) setAdding(""); }
    catch (cause) { setError(message(cause)); }
  }

  const tabs: { id: RoleTab; label: string }[] = [
    ...(!role.everyone ? [{ id: "display" as const, label: t("tabDisplay") }] : []),
    { id: "permissions", label: t("tabPermissions") },
    ...(!role.everyone ? [{ id: "members" as const, label: t("tabMembers", { holders: holders.length }) }] : []),
  ];

  return <section className={styles.roleEditor} aria-label={t("editRole", { role: role.name })}>
    <div className={styles.settingsTabs} role="tablist" aria-label={t("roleSections", { role: role.name })}>
      {tabs.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={tab === item.id ? "active" : ""}
        onClick={() => setTab(item.id)}>{item.label}</button>)}
    </div>
    {!editable && <p className="field-help">{t("onlyBelow")}</p>}

    {tab === "display" && <div className={styles.settingsSection}>
      <div className="field"><label htmlFor="role-name">{t("roleName")}</label>
        <input id="role-name" maxLength={100} value={name} disabled={!editable || busy} onChange={event => setName(event.target.value)} /></div>
      <fieldset className={styles.roleColors} disabled={!editable || busy}><legend className="field-label">{t("roleColor")}</legend>
        <button type="button" className={`${styles.roleSwatch} none ${color === null ? "checked" : ""}`} aria-pressed={color === null} aria-label={t("noColor")} onClick={() => setColor(null)} />
        {ROLE_COLORS.map(value => <button key={value} type="button" className={`${styles.roleSwatch} ${color === value ? "checked" : ""}`} aria-pressed={color === value}
          aria-label={t("colorValue", { hex: colorHex(value) })} style={{ background: colorHex(value) }} onClick={() => setColor(value)} />)}
        <input type="color" aria-label={t("otherColor")} value={color === null ? "#99aab5" : colorHex(color)} onChange={event => setColor(parseColor(event.target.value))} />
      </fieldset>
    </div>}

    {tab === "permissions" && <div className={styles.settingsSection}>
      <div className="search-field"><Search size={16} /><label className="sr-only" htmlFor="permission-search">{t("searchPermissions")}</label>
        <input id="permission-search" className="search-input" placeholder={t("searchPermissions")} value={query} onChange={event => setQuery(event.target.value)} /></div>
      <div className={styles.permissionsHeading}><h3>{t("serverPermissions")}</h3>
        <button type="button" className="link-button" disabled={!editable || !permissions || !canChange(access, permissions, 0)} onClick={() => setPermissions(0)}>{t("clearPermissions")}</button></div>
      {options.map(option => {
        const on = hasBit(permissions, option.id);
        const next = toggleBit(permissions, option.id, !on);
        return <Switch key={option.id} id={`permission-${option.id}`} label={option.label} description={option.description}
          checked={on} disabled={!editable || busy || !canChange(access, permissions, next)} onChange={value => setPermissions(toggleBit(permissions, option.id, value))} />;
      })}
      {!options.length && <p className="muted">{t("noPermissionFound")}</p>}
    </div>}

    {tab === "members" && <div className={styles.settingsSection}>
      {editable && can(access, "manageRoles") && <div className="inline-form">
        <label className="sr-only" htmlFor="role-add">{t("addMemberToRole")}</label>
        <select id="role-add" value={adding} onChange={event => setAdding(event.target.value)}>
          <option value="">{t("chooseSomeone")}</option>
          {members.filter(m => !m.roles.includes(role.id)).map(m => <option key={m.user.id} value={m.user.id}>{m.user.name}</option>)}
        </select>
        <button type="button" className="button secondary" disabled={!adding} onClick={() => void assign(adding, true)}><Plus size={16} />{t("add")}</button>
      </div>}
      {holders.length ? <ul className="people-list" aria-label={t("peopleWithRole", { role: role.name })}>
        {holders.map(m => <li key={m.user.id}><Avatar name={m.user.name} src={m.user.avatar} still={m.user.avatarStill} size="sm" />
          <div><strong>{m.user.name}</strong></div>
          {editable && <button type="button" className="icon-button small" aria-label={t("removeFromRole", { name: m.user.name, role: role.name })} onClick={() => void assign(m.user.id, false)}><X size={16} /></button>}
        </li>)}
      </ul> : <p className="muted">{t("nobodyHasRole")}</p>}
    </div>}

    {error && <p className="inline-error" role="alert">{error}</p>}
    {tab !== "members" && editable && <div className="dialog-actions">
      {!role.everyone && <button type="button" className="button danger-soft" disabled={busy} onClick={() => void remove()}><Trash2 size={16} />{t("deleteRole")}</button>}
      <button type="button" className="button secondary" disabled={busy || !changed} onClick={() => { setName(role.name); setColor(role.color); setPermissions(role.permissions); }}>{t("undo")}</button>
      <button type="button" className="button primary" disabled={busy || !changed || (!role.everyone && !name.trim())} onClick={() => void save()}>{busy ? common.t("saving") : t("saveChanges")}</button>
    </div>}
  </section>;
}

/** The invites the user may revoke: all of them with Gerenciar servidor, otherwise their own. */
function Invites({ server, access }: { server: Server; access: Access }) {
  const t = useT(servers);
  const [invites, setInvites] = useState<ServerInvite[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [lifetime, setLifetime] = useState<InviteLifetime>(DEFAULT_INVITE_LIFETIME);
  const [maxUses, setMaxUses] = useState<number | null>(null);
  const all = can(access, "manageServer");

  useEffect(() => {
    const controller = new AbortController();
    void api.invites(server.id, controller.signal)
      .then(result => { if (!controller.signal.aborted) setInvites(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
    return () => controller.abort();
  }, [server.id]);

  // Keeps the time left current and drops invites as they expire.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  async function create() {
    setBusy("new");
    setError("");
    try { const invite = await api.createInvite(server.id, { expiresIn: lifetime, maxUses }); setInvites(current => [invite, ...(current ?? [])]); setNow(Date.now()); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(null); }
  }

  async function copy(invite: ServerInvite) {
    try { await navigator.clipboard.writeText(invite.url); setCopied(invite.code); setError(""); }
    catch { setError(t("copyFailedShort")); }
  }

  async function revoke(invite: ServerInvite) {
    setBusy(invite.code);
    setError("");
    try { await api.revokeInvite(server.id, invite.code); setInvites(current => current?.filter(i => i.code !== invite.code) ?? null); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(null); }
  }

  const shown = invites?.filter(invite => inviteActive(invite.expiresAt, now));
  return <div className={styles.settingsSection}>
    <div className={styles.invitesHeading}>
      <p className="muted">{all ? t("allInvites") : t("ownInvites")}</p>
      <div className={styles.invitesCreate}>
        <label className="sr-only" htmlFor="invite-lifetime">{t("newInviteLifetime")}</label>
        <select id="invite-lifetime" value={lifetime} onChange={event => setLifetime(event.target.value as InviteLifetime)}>
          {INVITE_LIFETIMES.map(option => <option key={option.id} value={option.id}>{option.id === "never" ? t("neverExpiresOption") : t("expiresInOption", { lifetime: option.label })}</option>)}
        </select>
        <label className="sr-only" htmlFor="invite-max-uses">{t("newInviteMaxUses")}</label>
        <select id="invite-max-uses" value={maxUses ?? ""} onChange={event => setMaxUses(event.target.value ? Number(event.target.value) : null)}>
          {INVITE_MAX_USES.map(option => <option key={option.value ?? "none"} value={option.value ?? ""}>{option.label}</option>)}
        </select>
        <button type="button" className="button primary small" disabled={busy === "new"} onClick={() => void create()}><Plus size={16} />{busy === "new" ? t("creating") : t("createInvite")}</button>
      </div>
    </div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {!invites && !error && <p className="muted" role="status">{t("loadingInvites")}</p>}
    {shown && !shown.length && <p className="muted">{t("noInvites")}</p>}
    {!!shown?.length && <ul className={`people-list ${styles.invitesList}`} aria-label={t("activeInvites")}>
      {shown.map(invite => {
        const author = invite.author?.name ?? t("deletedAccount");
        return <li key={invite.code}>
          <Avatar name={author} src={invite.author?.avatar} still={invite.author?.avatarStill} size="sm" />
          <div><strong>{author}</strong><small>{expiresIn(invite.expiresAt, now)} · {usesLabel(invite.uses, invite.maxUses)}</small></div>
          <button type="button" className="icon-button small" aria-label={copied === invite.code ? t("linkCopiedShort") : t("copyInviteLink", { name: author })} title={invite.url} onClick={() => void copy(invite)}>
            {copied === invite.code ? <Check size={16} /> : <Copy size={16} />}</button>
          <button type="button" className="button danger-soft small" disabled={busy === invite.code} onClick={() => void revoke(invite)}>
            {busy === invite.code ? t("revoking") : t("revoke")}</button>
        </li>;
      })}
    </ul>}
  </div>;
}

function Bans({ server }: { server: Server }) {
  const t = useT(servers);
  const [bans, setBans] = useState<Ban[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void api.bans(server.id, controller.signal)
      .then(result => { if (!controller.signal.aborted) setBans(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
    return () => controller.abort();
  }, [server.id]);

  async function unban(ban: Ban) {
    setBusy(ban.user.id);
    setError("");
    try { await api.unban(server.id, ban.user.id); setBans(current => current?.filter(b => b.user.id !== ban.user.id) ?? null); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(null); }
  }

  return <div className={styles.settingsSection}>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {!bans && !error && <p className="muted" role="status">{t("loadingBans")}</p>}
    {bans && !bans.length && <p className="muted">{t("noBans")}</p>}
    {!!bans?.length && <ul className="people-list" aria-label={t("bannedPeople")}>
      {bans.map(ban => <li key={ban.user.id}><Avatar name={ban.user.name} src={ban.user.avatar} still={ban.user.avatarStill} size="sm" />
        <div><strong>{ban.user.name}</strong><small>{ban.reason || t("noReason")} · {formatDate(ban.createdAt, {})}</small></div>
        <button type="button" className="button secondary small" disabled={busy === ban.user.id} onClick={() => void unban(ban)}>{t("unban")}</button>
      </li>)}
    </ul>}
  </div>;
}
