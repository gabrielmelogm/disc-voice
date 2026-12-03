import { useSyncExternalStore } from "react";

/** Phone-sized windows: one pane at a time and a slimmer app bar. Same width as the stylesheets' `max-width: 720px`. */
export const COMPACT_QUERY = "(max-width: 720px)";

function query() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(COMPACT_QUERY) : null;
}

/** Whether the window is phone-sized right now. */
export function isCompact() {
  return query()?.matches ?? false;
}

function subscribe(onChange: () => void) {
  const list = query();
  list?.addEventListener("change", onChange);
  return () => list?.removeEventListener("change", onChange);
}

/** Whether the window is phone-sized, following it as it resizes or rotates. */
export function useCompact() {
  return useSyncExternalStore(subscribe, isCompact, () => false);
}
