import type { ChosenStatus, PresenceStatus } from "@noxxie/shared";
import { ui } from "@/locales/ui";

const STATUS_KEYS = {
  online: "statusOnline",
  idle: "statusIdle",
  dnd: "statusDnd",
  offline: "statusOffline",
} as const satisfies Record<PresenceStatus, string>;

/** A status's name in the current language ("Ausente", "Away"). */
export function statusLabel(status: PresenceStatus) {
  return ui.t(STATUS_KEYS[status]);
}

/** Each status's name, read in the current language whenever it is used. */
export const STATUS_LABELS: Readonly<Record<PresenceStatus, string>> = {
  get online() { return statusLabel("online"); },
  get idle() { return statusLabel("idle"); },
  get dnd() { return statusLabel("dnd"); },
  get offline() { return statusLabel("offline"); },
};

const HINT_KEYS = { online: "hintOnline", idle: "hintIdle", dnd: "hintDnd" } as const satisfies Record<ChosenStatus, string>;

const chosen = (value: ChosenStatus) => ({
  value,
  get label() { return statusLabel(value); },
  get hint() { return ui.t(HINT_KEYS[value]); },
});

/** Statuses the user can pick, in menu order; label and hint follow the current language. */
export const CHOSEN_STATUSES: readonly { readonly value: ChosenStatus; readonly label: string; readonly hint: string }[] = [
  chosen("online"),
  chosen("idle"),
  chosen("dnd"),
];

export const isOnline = (status: PresenceStatus | undefined) => !!status && status !== "offline";

/** "1 pessoa", "9 pessoas". */
export function peopleCount(count: number) {
  return ui.t("people", { count });
}
