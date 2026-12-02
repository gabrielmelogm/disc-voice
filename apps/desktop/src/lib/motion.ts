import { useEffect, useState, useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";
const KEY = "noxxie.animations";
const listeners = new Set<() => void>();

function query() {
  return typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null;
}

function readAnimations() {
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
}

let animations = readAnimations();

/**
 * Marks <html data-motion="reduced"> when the user turned the app's
 * animations off: base.css then stops animations and transitions, as it does
 * when the system asks for less motion.
 */
export function applyMotion() {
  if (animations) delete document.documentElement.dataset.motion;
  else document.documentElement.dataset.motion = "reduced";
}

export function setAnimations(on: boolean) {
  animations = on;
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch { /* The choice lasts for this session only. */ }
  applyMotion();
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The app's animations are on (Configurações › Aparência); turning them off makes it lighter. */
export function useAnimations() {
  return [useSyncExternalStore(subscribe, () => animations), setAnimations] as const;
}

/** Whether to skip motion now: the user turned animations off, or the system asks for less motion. */
export function motionReduced() {
  return !animations || !!query()?.matches;
}

/** The system asks for less motion (Windows' "Animation effects" off, for example). */
export function useSystemReducedMotion() {
  const [system, setSystem] = useState(() => !!query()?.matches);
  useEffect(() => {
    const media = query();
    if (!media) return;
    const update = () => setSystem(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  return system;
}

/** Less motion (the app's setting or the system's): animated images then start paused. */
export function useReducedMotion() {
  const on = useSyncExternalStore(subscribe, () => animations);
  const system = useSystemReducedMotion();
  return !on || system;
}

/** The animated URL, or its still frame when motion is reduced and one exists. */
export function motionSrc(url: string, still: string | null | undefined, reduced: boolean) {
  return reduced && still ? still : url;
}
