import type { InviteLifetime } from "@noxxie/shared";

/** The validity choices when creating an invite, in the order shown. */
export const INVITE_LIFETIMES: { id: InviteLifetime; label: string }[] = [
  { id: "1h", label: "1 hora" },
  { id: "1d", label: "1 dia" },
  { id: "7d", label: "7 dias" },
  { id: "30d", label: "30 dias" },
  { id: "never", label: "Nunca" },
];

export const DEFAULT_INVITE_LIFETIME: InviteLifetime = "30d";

/** The use limit choices, in the order shown; null is no limit. */
export const INVITE_MAX_USES: { value: number | null; label: string }[] = [
  { value: null, label: "Sem limite" },
  ...[1, 5, 10, 25, 50, 100].map(n => ({ value: n, label: n === 1 ? "1 uso" : `${n} usos` })),
];

/** How many people joined, e.g. "3 de 10 usos" or "1 uso". */
export function usesLabel(uses: number, maxUses: number | null): string {
  if (maxUses !== null) return `${uses} de ${maxUses} ${maxUses === 1 ? "uso" : "usos"}`;
  return `${uses} ${uses === 1 ? "uso" : "usos"}`;
}

/** For the share text: "vale para 1 pessoa", "não tem limite de usos". */
export function usesLimit(maxUses: number | null): string {
  if (maxUses === null) return "não tem limite de usos";
  return `vale para ${maxUses} ${maxUses === 1 ? "pessoa" : "pessoas"}`;
}

const relative = new Intl.RelativeTimeFormat("pt-BR", { numeric: "always" });

/** How long until an invite stops working, e.g. "expira em 29 dias"; null never expires. */
export function expiresIn(expiresAt: string | null, now = Date.now()): string {
  if (expiresAt === null) return "nunca expira";
  const left = new Date(expiresAt).getTime() - now;
  if (left <= 0) return "expirado";
  const minutes = Math.ceil(left / 60_000);
  if (minutes < 60) return `expira ${relative.format(minutes, "minute")}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `expira ${relative.format(hours, "hour")}`;
  return `expira ${relative.format(Math.floor(hours / 24), "day")}`;
}

/** Whether the invite still works at `now`. */
export function inviteActive(expiresAt: string | null, now = Date.now()): boolean {
  return expiresAt === null || new Date(expiresAt).getTime() > now;
}
