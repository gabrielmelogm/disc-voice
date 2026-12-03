import { can, type Access } from "@/lib/roles";

export type ServerSettingsPage = "overview" | "roles" | "invites" | "bans";

/**
 * Which server settings pages the user can open; none means no settings at all.
 * Apart from the dialog, which loads only when opened.
 */
export function settingsPages(access: Access): ServerSettingsPage[] {
  return [
    ...(access.owner || can(access, "manageServer") ? ["overview" as const] : []),
    ...(can(access, "manageRoles") ? ["roles" as const] : []),
    ...(can(access, "createInvite") ? ["invites" as const] : []),
    ...(can(access, "banMembers") ? ["bans" as const] : []),
  ];
}
