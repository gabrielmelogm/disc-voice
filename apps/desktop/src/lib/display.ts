import { formatDate, formatTime, getLocale } from "@/i18n";
import { common } from "@/locales/common";

/** Initials of the first and last words of a name ("Clube do Livro" → "CL", "Levi" → "L"). */
export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const picked = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return picked.map(word => Array.from(word)[0]).join("").toLocaleUpperCase(getLocale()) || "?";
}

/** Hides most of the local part of an e-mail address ("levi@x.com" → "l•••@x.com"). */
export function maskEmail(email: string) {
  const at = email.lastIndexOf("@");
  if (at < 1) return email;
  return `${Array.from(email)[0]}••••${email.slice(at)}`;
}

export function messageTime(iso: string) {
  const date = new Date(iso);
  const now = new Date();
  const time = formatTime(date);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return common.t("todayAt", { time });
  if (date.toDateString() === yesterday.toDateString()) return common.t("yesterdayAt", { time });
  return common.t("dateAt", { date: formatDate(date, {}), time });
}

export function dayLabel(iso: string) {
  const date = new Date(iso);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return common.t("today");
  if (date.toDateString() === yesterday.toDateString()) return common.t("yesterday");
  return formatDate(date);
}
