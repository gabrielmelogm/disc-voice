import { useEffect, useState, useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";
const KEY = "noxxie.animations";
const GIFS_KEY = "noxxie.gifs";
const listeners = new Set<() => void>();

function query() {
  return typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null;
}

function readAnimations() {
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
}

let animations = readAnimations();

function readGifs() {
  try { return localStorage.getItem(GIFS_KEY) !== "still"; } catch { return true; }
}

let gifs = readGifs();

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

/** GIFs (photos, banners, chat) always play; off, they show their still frame and play under the pointer. */
export function setGifsAlways(on: boolean) {
  gifs = on;
  try {
    if (on) localStorage.removeItem(GIFS_KEY);
    else localStorage.setItem(GIFS_KEY, "still");
  } catch { /* The choice lasts for this session only. */ }
  listeners.forEach(listener => listener());
}

/** "Completo": everything moves. "Leve": no interface animations, GIFs only under the pointer. */
export type MotionPreset = "full" | "light";

export function setMotionPreset(preset: MotionPreset) {
  setAnimations(preset === "full");
  setGifsAlways(preset === "full");
}

/** The preset the two options match, or `custom` when they were chosen apart. */
export function motionPreset(state: { animations: boolean; gifs: boolean }): MotionPreset | "custom" {
  return state.animations && state.gifs ? "full" : !state.animations && !state.gifs ? "light" : "custom";
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Both motion options at once, for the settings' "Modo leve" section. */
export function useMotionPrefs() {
  const animationsOn = useSyncExternalStore(subscribe, () => animations);
  const gifsAlways = useSyncExternalStore(subscribe, () => gifs);
  return { animations: animationsOn, gifs: gifsAlways, preset: motionPreset({ animations: animationsOn, gifs: gifsAlways }) };
}

/** Whether to skip motion now: the user turned animations off, or the system asks for less motion. */
export function motionReduced() {
  return !animations || !!query()?.matches;
}

/**
 * GIFs show their still frame (and play under the pointer or on request): the user turned
 * "Sempre reproduzir os GIFs" off, or the system asks for less motion.
 */
export function useStillGifs() {
  const on = useSyncExternalStore(subscribe, () => gifs);
  const [system, setSystem] = useState(() => !!query()?.matches);
  useEffect(() => {
    const media = query();
    if (!media) return;
    const update = () => setSystem(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  return !on || system;
}

/** The animated URL, or its still frame when motion is reduced and one exists. */
export function motionSrc(url: string, still: string | null | undefined, reduced: boolean) {
  return reduced && still ? still : url;
}
