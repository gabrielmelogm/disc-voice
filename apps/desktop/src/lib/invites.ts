import type { InviteLifetime } from "@noxxie/shared";
import { formatRelative } from "@/i18n";
import { servers } from "@/locales/servers";

const LIFETIME_KEYS = {
  "1h": "lifetime1h",
  "1d": "lifetime1d",
  "7d": "lifetime7d",
  "30d": "lifetime30d",
  never: "lifetimeNever",
} as const satisfies Record<InviteLifetime, string>;

/** The validity choices when creating an invite, in the order shown; `label` is in the current language. */
export const INVITE_LIFETIMES: { id: InviteLifetime; readonly label: string }[] = (["1h", "1d", "7d", "30d", "never"] as const).map(id => ({
  id,
  get label() { return servers.t(LIFETIME_KEYS[id]); },
}));

export const DEFAULT_INVITE_LIFETIME: InviteLifetime = "30d";

/** The use limit choices, in the order shown; null is no limit. `label` is in the current language. */
export const INVITE_MAX_USES: { value: number | null; readonly label: string }[] = [null, 1, 5, 10, 25, 50, 100].map(value => ({
  value,
  get label() { return value === null ? servers.t("noUseLimit") : servers.t("maxUses", { count: value }); },
}));

/** How many people joined, e.g. "3 de 10 usos" or "1 uso". */
export function usesLabel(uses: number, maxUses: number | null): string {
  if (maxUses !== null) return servers.t("usesOf", { uses, count: maxUses });
  // Zero takes the plural ("0 usos"), so the form is picked by hand.
  return servers.t(uses === 1 ? "usesOne" : "usesMany", { count: uses });
}

/** For the share text: "vale para 1 pessoa", "não tem limite de usos". */
export function usesLimit(maxUses: number | null): string {
  if (maxUses === null) return servers.t("limitNone");
  return servers.t("limitPeople", { count: maxUses });
}

/** How long until an invite stops working, e.g. "expira em 29 dias"; null never expires. */
export function expiresIn(expiresAt: string | null, now = Date.now()): string {
  if (expiresAt === null) return servers.t("neverExpires");
  const left = new Date(expiresAt).getTime() - now;
  if (left <= 0) return servers.t("expired");
  const minutes = Math.ceil(left / 60_000);
  const hours = Math.floor(minutes / 60);
  const time = minutes < 60 ? formatRelative(minutes, "minute")
    : hours < 24 ? formatRelative(hours, "hour")
    : formatRelative(Math.floor(hours / 24), "day");
  return servers.t("expiresRelative", { time });
}

/** Whether the invite still works at `now`. */
export function inviteActive(expiresAt: string | null, now = Date.now()): boolean {
  return expiresAt === null || new Date(expiresAt).getTime() > now;
}
