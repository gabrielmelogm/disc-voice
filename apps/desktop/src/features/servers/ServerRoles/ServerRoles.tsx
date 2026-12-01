import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Ban, Crown } from "lucide-react";
import type { Permission, Role, User } from "@noxxie/shared";
import { api, message } from "@/lib/api";
import { can, colorHex, NO_ACCESS, outranks, type Access, type MemberBadge } from "@/lib/roles";
import { useT } from "@/i18n";
import { common } from "@/locales/common";
import { roles as rolesText } from "@/locales/roles";
import { Avatar } from "@/shared/ui";
import styles from "./ServerRoles.module.css";

/** The open server's roles and what the user may do there; empty outside a server. */
export interface ServerRoles {
  serverId: string | null;
  serverName: string;
  roles: Role[];
  /** Each member's owner flag and roles, by user id. */
  badges: Record<string, MemberBadge>;
  /** Each member's access, by user id. */
  access: Record<string, Access>;
  /** The signed-in user's access. */
  self: Access;
}

const EMPTY: ServerRoles = { serverId: null, serverName: "", roles: [], badges: {}, access: {}, self: NO_ACCESS };
const Context = createContext<ServerRoles>(EMPTY);

export function ServerRolesProvider({ value, children }: { value: ServerRoles | null; children: ReactNode }) {
  return <Context.Provider value={value ?? EMPTY}>{children}</Context.Provider>;
}

export const useServerRoles = () => useContext(Context);

/** Whether the user may do this in the open server. */
export function useCan(permission: Permission) {
  const { serverId, self } = useServerRoles();
  return !!serverId && can(self, permission);
}

/** Whether the user may ban this person from the server of `roles`. */
export function canBanUser({ serverId, self, access }: ServerRoles, userId: string) {
  const other = access[userId];
  return !!serverId && !!other && can(self, "banMembers") && outranks(self, other);
}

/**
 * Whether the user may silence (`muteMembers`) or move and disconnect
 * (`moveMembers`) this person in the voice rooms of `roles`'s server.
 */
export function canModerateVoice({ serverId, self, access }: ServerRoles, userId: string, permission: "muteMembers" | "moveMembers") {
  const other = access[userId];
  return !!serverId && !!other && can(self, permission) && outranks(self, other);
}

/** Whether the user may ban this person from the open server. */
export function useCanBan(userId: string) {
  return canBanUser(useServerRoles(), userId);
}

export function OwnerBadge() {
  const t = useT(rolesText);
  return <span className={`${styles.roleBadge} ${styles.roleOwner}`} title={t("ownerTooltip")}><Crown size={11} aria-hidden="true" />{t("owner")}</span>;
}

export function RoleChip({ role }: { role: Pick<Role, "name" | "color"> }) {
  return <span className={`${styles.roleBadge} ${styles.roleChip}`} title={role.name}>
    <span className={styles.roleDot} style={role.color !== null ? { background: colorHex(role.color) } : undefined} aria-hidden="true" />{role.name}
  </span>;
}

/** The owner badge and the highest role, next to a name. */
export function TopRoleBadge({ badge }: { badge: MemberBadge | undefined }) {
  if (!badge) return null;
  if (badge.owner) return <OwnerBadge />;
  return badge.roles[0] ? <RoleChip role={badge.roles[0]} /> : null;
}

/** Every role of a member, as on the profile card. */
export function RoleBadges({ badge, label }: { badge: MemberBadge | undefined; label?: string }) {
  const t = useT(rolesText);
  if (!badge || (!badge.owner && !badge.roles.length)) return null;
  return <ul className="role-badges" aria-label={label ?? t("roles")}>
    {badge.owner && <li><OwnerBadge /></li>}
    {badge.roles.map(role => <li key={role.id}><RoleChip role={role} /></li>)}
  </ul>;
}

/** Asks for an optional reason before banning someone from the server. */
export function BanDialog({ serverId, serverName, user, onClose, onBanned }: {
  serverId: string; serverName: string; user: User; onClose: () => void; onBanned?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = useT(rolesText);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  async function confirm() {
    setBusy(true);
    setError("");
    try { await api.ban(serverId, user.id, reason.trim()); onBanned?.(); onClose(); }
    catch (cause) { setError(message(cause)); setBusy(false); }
  }

  return <dialog ref={ref} className="action-dialog" aria-labelledby="ban-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <form method="dialog" onSubmit={event => { event.preventDefault(); void confirm(); }}>
      <div className="dialog-heading"><h2 id="ban-title">{t("banTitle", { name: user.name })}</h2></div>
      <p className="lede">{t("banLede", { name: user.name, server: serverName })}</p>
      <blockquote className="delete-preview"><Avatar name={user.name} src={user.avatar} still={user.avatarStill} size="sm" /><span>{user.name}</span></blockquote>
      <div className="field"><label htmlFor="ban-reason">{t("banReason")}</label>
        <input id="ban-reason" autoFocus maxLength={512} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} placeholder={t("banReasonPlaceholder")} /></div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button secondary" onClick={onClose}>{common.t("cancel")}</button>
        <button type="submit" className="button danger" disabled={busy}><Ban size={16} />{busy ? t("banning") : t("ban")}</button>
      </div>
    </form>
  </dialog>;
}
